// Gets the instance going again after a model provider said no. A spent quota pauses the provider; when its reset time comes, this makes one
// smallest request, and only an answer releases the pause, through the same command a person uses. A pause whose tries are used up stays for
// a person, who can release it at any time. Gates a rate limit closed open again by themselves after a short wait, and so do gates closed
// by a Turn that a lost Codex child cut off, once the child is back (`canStart` holds only while the runtime is ready), and gates closed by a
// message whose outcome is clear by now: it was done after all, or it never began. No message is sent again here.
import { CHILD_LOSS_GATE_WAIT_MS, CHILD_LOSS_RECOVERY_ACTOR, PROVIDER_RECOVERY_ACTOR } from "@evoloop/contracts/provider-hold";
import type { CommandInput, CommandResult, Principal } from "@evoloop/contracts";
import type { ProviderProbeResult, RuntimeProvider } from "@evoloop/contracts/runtime";
import { claimDueProbes, listChildLossGates, listNeverBeganSenderNotices, listSelfOpeningGates, settleProbe, type ChildLossGate, type SelfOpeningKind } from "@evoloop/adapter-postgres/provider-recovery";
import { listChildLossSenderNotices } from "@evoloop/adapter-postgres/child-loss";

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
  /**
   * Tells the agent Session that sent a message which a lost child cut off, or which never began, that it was not sent again (the existing
   * notice path: an ordinary message from the notice sender). Never a person. The ids are fixed per message.
   */
  tellSender?(projectId: string, senderSessionId: string, content: string, messageId: string, operationId: string):
    Promise<{ ok: true } | { ok: false; reason: string; definitelyRejected?: boolean }>;
}

const SENDER_RETRY_MS = 10 * 60_000;
/** What a resume by the system records, for whoever reads the Session's recovery afterwards. */
const OPENS: Record<SelfOpeningKind, { evidence: string; reason: string; after: string }> = {
  no_room: { evidence: "rate-limited outcome", after: "a rate limit", reason: "上一轮因模型服务没有容量而失败，结果明确，等待后自动恢复接活。" },
  completed: { evidence: "completed outcome of message", after: "a message read back as done", reason: "上一轮先前结果不明，后来读到已经做完了，自动恢复接活。那条消息没有重发。" },
  never_began: { evidence: "message that never began", after: "a message that never began", reason: "上一轮没有跑起来，结果明确，等待后自动恢复接活。那条消息没有做，也没有重发，需要的话请重发。" },
};
/** Only this pump holds it: it exists in no identity file, and no token resolves to it. */
const recoveryPrincipal = (projectId: string, actorId = PROVIDER_RECOVERY_ACTOR): Principal =>
  ({ actorId, projectIds: [projectId], permissions: ["session"], decisions: true, identityKind: "agent" });

const lossText: Record<string, string> = { process_exited: "子进程退出", stdout_closed: "子进程输出关闭", stdin_error: "子进程不再读输入", line_limit: "一行输出超过上限，连接被本侧切断" };
/**
 * What the resume records, for whoever reads the Session's recovery afterwards. The interrupted message or Run is not sent again: the
 * existing rule sends a message again only when the model service had no room (provider-hold.ts, retriesAfterWait), and never reruns a Run.
 */
export function childLossResumeReason(gate: Pick<ChildLossGate, "causeKind" | "lossReason">): string {
  const original = gate.causeKind === "run"
    ? "被打断的 Run 不自动重跑，它的 Leader 照常收到失败通知"
    : "被打断的那条消息按现有规则不重发（只有模型服务没有容量时才自动重发），发送方需要时请重发";
  return `Codex ${lossText[gate.lossReason] ?? gate.lossReason}，打断了上一轮；原生历史读回结果明确是中断。引擎已重新接上，自动恢复接活。${original}。`;
}

/** What the sender of an interrupted message is told, in Chinese and in English (agent Sessions may work in either). */
export function childLossSenderText(notice: { messageId: string; sessionId: string; lostAt: string }): string {
  return `【消息被打断，没有重发】你发给会话 ${notice.sessionId} 的消息（${notice.messageId}）在 ${notice.lostAt} 被 Codex 引擎断开打断了。会话已自动恢复，但这条消息按规则不重发；如果还需要，请重新发送。\n`
    + `[Interrupted, not resent] Your message ${notice.messageId} to Session ${notice.sessionId} was cut off by a Codex runtime disconnect at ${notice.lostAt}. `
    + "The Session is running again, but the message is not replayed; send it again if it is still needed.";
}
/** The same for a message that never began. It says nothing of the Session: its gate may stay closed for a person. */
export function neverBeganSenderText(notice: { messageId: string; sessionId: string; at: string }): string {
  return `【消息没有跑，没有重发】你在 ${notice.at} 发给会话 ${notice.sessionId} 的消息（${notice.messageId}）没有跑起来，那边什么都没做。这条消息按规则不重发；如果还需要，请重新发送。\n`
    + `[Never ran, not resent] Your message ${notice.messageId} to Session ${notice.sessionId}, sent at ${notice.at}, never began there and nothing was done. It is not sent again; send it again if it is still needed.`;
}

export class ProviderRecoveryPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Each refusal is noted once, not every round; a sender notice that failed waits this long before it is tried again. */
  private readonly noted = new Set<string>();
  private readonly senderRetryAt = new Map<string, number>();
  /** Sender notices refused for good (no notice sender, a refused post): not tried again by this coordinator, and kept out of the batch. */
  private readonly senderGivenUp = new Set<string>();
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
      for (const step of [() => this.tryHolds(projectId), () => this.openGates(projectId), () => this.openChildLossGates(projectId), () => this.tellSenders(projectId)])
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
    for (const gate of await listSelfOpeningGates(this.deps.pool, projectId, this.now())) {
      const { evidence, reason, after } = OPENS[gate.kind];
      const resumed = await this.deps.execute(recoveryPrincipal(projectId), { projectId, operationId: this.deps.nextId(), type: "runtime.session.recovery.resume",
        sessionId: gate.sessionId, expectedVersion: gate.version, expectedCauseId: gate.causeId, resumeMessageId: gate.resumeMessageId,
        evidenceRef: `${evidence} ${gate.causeId}`, reason });
      // Refused: the Session is busy just then, or a person was there first. No decision is recorded, so it is not a try; the next round looks again.
      if (resumed.status === "rejected") this.noteOnce(gate, `Session ${gate.sessionId} stays blocked after ${after}: ${resumed.code}.`);
    }
  }
  /** One line for each closing of a gate, however often its resume is refused. */
  private noteOnce(gate: { sessionId: string; causeId: string; version: number }, line: string): void {
    const key = `${gate.sessionId}:${gate.causeId}:${gate.version}`;
    if (this.noted.has(key)) return;
    this.noted.add(key);
    if (this.noted.size > 1000) this.noted.delete(this.noted.values().next().value!);
    this.deps.onNote?.(line);
  }

  private async openChildLossGates(projectId: string): Promise<void> {
    const before = new Date(Date.parse(this.now()) - CHILD_LOSS_GATE_WAIT_MS).toISOString();
    for (const gate of await listChildLossGates(this.deps.pool, projectId, before)) {
      const resumed = await this.deps.execute(recoveryPrincipal(projectId, CHILD_LOSS_RECOVERY_ACTOR), { projectId, operationId: this.deps.nextId(),
        type: "runtime.session.recovery.resume", sessionId: gate.sessionId, expectedVersion: gate.version, expectedCauseId: gate.causeId,
        resumeMessageId: gate.resumeMessageId, evidenceRef: `child-loss ${gate.lossReason} at ${gate.lostAt}; interrupted ${gate.causeKind} ${gate.causeId}`,
        reason: childLossResumeReason(gate) });
      // Refused: someone else decided first, or the Session changed. The on-call alert of the loss then goes out once its wait is over.
      if (resumed.status === "rejected") this.noteOnce(gate, `Session ${gate.sessionId} stays blocked after a lost Codex child: ${resumed.code}.`);
    }
  }

  /**
   * The agent Sessions whose message a lost child cut off, or never began, hear that it was not sent again: at most once each. A failed post
   * is tried again after SENDER_RETRY_MS; one refused for good is noted once and left. Neither keeps newer notices out of the batch.
   */
  private async tellSenders(projectId: string): Promise<void> {
    if (!this.deps.tellSender) return;
    const now = Date.parse(this.now());
    for (const [id, at] of this.senderRetryAt) if (at <= now) this.senderRetryAt.delete(id);
    const skip = [...this.senderGivenUp, ...this.senderRetryAt.keys()];
    const notices = [...(await listChildLossSenderNotices(this.deps.pool, projectId, skip)).map(notice => ({ ...notice, text: childLossSenderText(notice) })),
      ...(await listNeverBeganSenderNotices(this.deps.pool, projectId, this.now(), skip)).map(notice => ({ ...notice, text: neverBeganSenderText(notice) }))];
    for (const notice of notices) {
      const sent = await this.deps.tellSender(projectId, notice.senderSessionId, notice.text, notice.noticeMessageId, notice.noticeOperationId)
        .catch((): { ok: false; reason: string; definitelyRejected?: boolean } => ({ ok: false, reason: "POST_FAILED" }));
      if (sent.ok) continue;
      if (sent.definitelyRejected || sent.reason.startsWith("NOTICE_SENDER_UNAVAILABLE")) {
        this.senderGivenUp.add(notice.messageId);
        if (this.senderGivenUp.size > 10_000) this.senderGivenUp.delete(this.senderGivenUp.values().next().value!);
        this.deps.onNote?.(`The sender of message ${notice.messageId} cannot be told it was not resent: ${sent.reason.slice(0, 80)}.`);
      } else this.senderRetryAt.set(notice.messageId, now + SENDER_RETRY_MS);
    }
  }
}
