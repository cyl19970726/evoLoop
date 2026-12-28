// Gets the instance going again after a model provider said no. A spent quota pauses the provider; when its reset time comes, this makes one
// smallest request, and only an answer releases the pause, through the same command a person uses. A pause whose tries are used up stays for
// a person, who can release it at any time. Gates a rate limit closed open again by themselves after a short wait, and so do gates closed
// by a Turn that a lost Codex child cut off, once the child is back (`canStart` holds only while the runtime is ready), and gates closed by a
// message whose outcome is clear by now: it was done after all, or it never began. No message is sent again here.
// The Leader hears of a provider that has stopped for an hour, and that it goes on again: queued work waits through a pause without a word.
import { CHILD_LOSS_GATE_WAIT_MS, CHILD_LOSS_RECOVERY_ACTOR, PROVIDER_PROBE_MAX_ATTEMPTS, PROVIDER_RECOVERY_ACTOR } from "@evoloop/contracts/provider-hold";
import type { CommandInput, CommandResult, Principal } from "@evoloop/contracts";
import type { ProviderProbeResult, RuntimeProvider } from "@evoloop/contracts/runtime";
import { LOGIN_ENDED, claimDueProbes, holdStops, listChildLossGates, listLoginsFoundLate, listLongStops, listLongStopsOver, listNeverBeganSenderNotices, listSelfOpeningGates, settleProbe,
  type ChildLossGate, type LoginFoundLate, type LongStop, type LongStopOver, type SelfOpeningKind } from "@evoloop/adapter-postgres/provider-recovery";
import { listChildLossSenderNotices } from "@evoloop/adapter-postgres/child-loss";
import { heldName, lengthText } from "../ops-alerts/message.js";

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
  /** The Leader Session that can take a message now, and the provider it runs on; null when there is none. It hears of a long stop through `tellSender`. */
  leader?(projectId: string): Promise<{ sessionId: string; provider: RuntimeProvider } | null>;
}

const SENDER_RETRY_MS = 10 * 60_000;
/** What a resume by the system records, for whoever reads the Session's recovery afterwards. */
const OPENS: Record<SelfOpeningKind, { evidence: string; reason: string; after: string }> = {
  no_room: { evidence: "rate-limited outcome", after: "a rate limit", reason: "上一轮因模型服务没有容量而失败，结果明确，等待后自动恢复接活。" },
  completed: { evidence: "completed outcome of message", after: "a message read back as done", reason: "上一轮先前结果不明，后来读到已经做完了，自动恢复接活。那条消息没有重发。" },
  never_began: { evidence: "message that never began", after: "a message that never began", reason: "上一轮没有跑起来，结果明确，等待后自动恢复接活。那条消息没有做，也没有重发，需要的话请重发。" },
  other_account: { evidence: "spent quota of message or Run", after: "a change to another account", reason: "上一轮因额度用完而失败，之后换成了别的账号的模型，那个账号没停，自动恢复接活。" },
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

/** What the Leader is told of a provider that has stopped for an hour. Never the provider's own words. */
export function longStopText(stop: Pick<LongStop, "provider" | "account" | "model" | "category" | "openedAt" | "nextProbeAt" | "tasks" | "messages">): string {
  return `【模型服务停着】${heldName(stop)}的${stop.category === "authentication_failed" ? LOGIN_ENDED : "额度用完了"}，从 ${stop.openedAt} 停到现在。`
    + (stop.tasks || stop.messages ? `在等它的有 ${stop.tasks} 件活、${stop.messages} 句话，都还排着，不用重派。` : "现在没有活在等它。")
    + (stop.nextProbeAt ? `${stop.category === "authentication_failed" ? "要先有人重新登录。" : ""}系统会在 ${stop.nextProbeAt} 自己再试，通了就接着走；试满 ${PROVIDER_PROBE_MAX_ATTEMPTS} 次还不通，要有人放行。` : `系统不会再自己试，要有人${stop.category === "authentication_failed" ? "重新登录，再" : ""}放行。`);
}
/** Told as a spent quota, and a later try found the login gone too. */
export function loginFoundLateText(stop: Pick<LoginFoundLate, "provider" | "account" | "model" | "openedAt" | "nextProbeAt">): string {
  return `【模型服务停着】${heldName(stop)}从 ${stop.openedAt} 停到现在，先前说的是额度用完，后来试出登录也失效了，要先有人重新登录。`
    + (stop.nextProbeAt ? `登录好了，系统会在 ${stop.nextProbeAt} 自己再试，通了就接着走；试满 ${PROVIDER_PROBE_MAX_ATTEMPTS} 次还不通，要有人放行。` : "系统不会再自己试，登录好了要有人放行。");
}
export function longStopOverText(over: Pick<LongStopOver, "provider" | "account" | "model" | "since" | "stoppedMs" | "releasedAt" | "leftBehind">): string {
  return `【模型服务恢复了】${heldName(over)}从 ${over.since} 起一共停了 ${lengthText(over.stoppedMs)}，${over.releasedAt} 放行。`
    + "排着的接着走。停下那一刻正在做的不会自己重做，还要的话重新发。" + (over.leftBehind ? `有 ${over.leftBehind} 个会话没有跟着接回，要有人放行。` : "");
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
      for (const step of [() => this.tryHolds(projectId), () => this.openGates(projectId), () => this.openChildLossGates(projectId), () => this.tellSenders(projectId),
        () => this.tellLeader(projectId)])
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
      if (resumed.status === "rejected") this.noteGate(gate, `Session ${gate.sessionId} stays blocked after ${after}: ${resumed.code}.`);
    }
  }
  /** One line for each closing of a gate, however often its resume is refused. */
  private noteGate(gate: { sessionId: string; causeId: string; version: number }, line: string): void {
    this.noteOnce(`${gate.sessionId}:${gate.causeId}:${gate.version}`, line);
  }
  private noteOnce(key: string, line: string): void {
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
      if (resumed.status === "rejected") this.noteGate(gate, `Session ${gate.sessionId} stays blocked after a lost Codex child: ${resumed.code}.`);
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
    for (const notice of notices)
      await this.tell(projectId, notice.senderSessionId, notice.text, { messageId: notice.noticeMessageId, operationId: notice.noticeOperationId },
        notice.messageId, `The sender of message ${notice.messageId} cannot be told it was not resent`);
  }
  /** Posts one notice; `key` is what a failed or refused one is remembered by. */
  private async tell(projectId: string, sessionId: string, text: string, ids: { messageId: string; operationId: string }, key: string, refused: string): Promise<void> {
    const sent = await this.deps.tellSender!(projectId, sessionId, text, ids.messageId, ids.operationId)
      .catch((): { ok: false; reason: string; definitelyRejected?: boolean } => ({ ok: false, reason: "POST_FAILED" }));
    if (sent.ok) return;
    if (sent.definitelyRejected || sent.reason.startsWith("NOTICE_SENDER_UNAVAILABLE")) {
      this.senderGivenUp.add(key);
      if (this.senderGivenUp.size > 10_000) this.senderGivenUp.delete(this.senderGivenUp.values().next().value!);
      this.deps.onNote?.(`${refused}: ${sent.reason.slice(0, 80)}.`);
    } else this.senderRetryAt.set(key, Date.parse(this.now()) + SENDER_RETRY_MS);
  }

  /**
   * A stop of an hour: the Leader hears of it once, once more where it turns out to need a login, and once that it is over. A Leader whose own Session it stops could not read it, so it hears
   * only at the end, how long that was. The alert of the on-call makes no difference (listLongStops).
   */
  private async tellLeader(projectId: string): Promise<void> {
    if (!this.deps.leader || !this.deps.tellSender) return;
    const now = this.now();
    const notices = [...(await listLongStops(this.deps.pool, projectId, now)).map(stop => ({ ...stop, text: longStopText(stop), due: (readsNow: boolean) => readsNow })),
      ...(await listLoginsFoundLate(this.deps.pool, projectId)).map(stop => ({ ...stop, text: loginFoundLateText(stop), due: (readsNow: boolean) => readsNow })),
      ...(await listLongStopsOver(this.deps.pool, projectId, now)).map(over => ({ ...over, text: longStopOverText(over), due: (readsNow: boolean) => over.told || !readsNow }))]
      .filter(notice => !this.senderGivenUp.has(notice.messageId) && !this.senderRetryAt.has(notice.messageId));
    if (!notices.length) return;
    const leader = await this.deps.leader(projectId);
    for (const notice of notices) {
      const name = `Provider hold ${notice.holdId} (${notice.provider})`;
      if (!leader) this.noteOnce(notice.holdId, `${name}: no Leader Session to tell that it has stopped for long.`);
      else if (notice.due(!await holdStops(this.deps.pool, projectId, notice.holdId, leader.sessionId))) await this.tell(projectId, leader.sessionId, notice.text, notice, notice.messageId, `${name}: the Leader cannot be told`);
    }
  }
}
