import { z } from "zod";
import { sessionTargetSchema, type SessionTarget } from "./session-work.js";
import type { PreTurnProof } from "./runtime.js";

const id = z.uuid();
const note = z.string().trim().min(1).max(4000);
const startIdentity = z.string().trim().min(1).max(240);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const base = { projectId: id, operationId: id };
export const messageTaskContext = z.strictObject({ taskId: id, taskRevisionId: id });
export type MessageTaskContext = z.infer<typeof messageTaskContext>;
export const sessionMessageCommands = [
  z.strictObject({ ...base, type: z.literal("session.message.post"), messageId: id,
    target: sessionTargetSchema, content: z.string().trim().min(1).max(16000),
    context: messageTaskContext.optional(), replyToMessageId: id.optional() }),
  z.strictObject({ ...base, type: z.literal("session.message.cancel"), messageId: id,
    expectedVersion: z.number().int().positive(), reason: note }),
  /** The sender keeps a message that a Run stop marked superseded: it becomes deliverable again. (Cancelling it is session.message.cancel.) */
  z.strictObject({ ...base, type: z.literal("session.message.confirmSuperseded"), messageId: id,
    expectedVersion: z.number().int().positive(), reason: note }),
  z.strictObject({ ...base, type: z.literal("session.message.receipt"), messageId: id,
    stage: z.literal("read"), evidence: note }),
  z.strictObject({ ...base, type: z.literal("session.message.reconcile"), messageId: id,
    sessionId: id, processingId: id, nativeTurnId: z.string().trim().min(1).max(256),
    expectedMessageVersion: z.number().int().positive(), expectedProcessingVersion: z.number().int().positive(), reason: note }),
  z.strictObject({ ...base, type: z.literal("session.message.interrupt"), messageId: id,
    sessionId: id, processingId: id, nativeTurnId: z.string().trim().min(1).max(256),
    expectedMessageVersion: z.number().int().positive(), expectedProcessingVersion: z.number().int().positive(), reason: note }),
  z.strictObject({ ...base, type: z.literal("session.message.manualStop"), messageId: id,
    sessionId: id, processingId: id, preflightId: id, nativeTurnId: z.string().trim().min(1).max(256),
    expectedMessageVersion: z.number().int().positive(), expectedProcessingVersion: z.number().int().positive(),
    oldCoordinatorPid: z.number().int().positive(), oldNativePid: z.number().int().positive(),
    oldCoordinatorStartIdentity: startIdentity, oldNativeStartIdentity: startIdentity,
    exitEvidenceRef: note, exitEvidenceHash: hash,
    observedNativeStatus: z.enum(["inProgress", "interrupted", "failed"]),
    observedThreadStatus: z.enum(["idle", "notLoaded"]),
    observedItemCount: z.number().int().nonnegative(), observedItemIdsHash: hash, reason: note }),
] as const;
/** The line that nominates a Task for architecture review, and how it is written (migrations 181 and 186). */
export const reviewNominationFormat = "要求架构审核 <仓库>#<PR号>";
// 186 reads the same line in SQL (session_message_review_nomination.review_ref); keep the two patterns the same.
const nominationLine = /^[ \t]*要求架构审核[ \t]+([a-z0-9_.-]+\/[a-z0-9_.-]+#[1-9][0-9]*)[ \t]*$/;
// A line that opens like a nomination: the words (after a list mark, emphasis or 请) followed by something other than
// running text. Quoted lines (>) and the words inside a sentence are ordinary text. \s also covers the full-width and
// no-break spaces a Chinese input method leaves, which the line above does not accept.
const nominationOpening = /^\s*(?:[-*+•]\s+|\d{1,3}[.)、]\s*)?[*_`"“「]*请?要求架构审核(?:\s*$|\s*[:：,，(（"“「`*_#A-Za-z0-9]|\s+\S)/;

/**
 * The architecture-review nomination in a message. One line of its own names the PR (`ref`); the rest of the message is
 * ordinary text. `problem` says why a line that opens like a nomination names nothing: the sender has to be told, since
 * otherwise the review step would silently not exist. Null: the message has nothing to do with a nomination.
 */
export function reviewNomination(content: string): { ref: string } | { problem: string } | null {
  const refs = new Set<string>();
  for (const line of content.split(/\r?\n/)) {
    const ref = nominationLine.exec(line)?.[1];
    if (ref) refs.add(ref);
    else if (nominationOpening.test(line)) return { problem: `这一行不合格式：「${line.trim().slice(0, 120)}」` +
      // The two lines look the same on screen, so the space itself has to be named.
      (nominationLine.test(line.replace(/\s/g, " ")) ? "，里面有全角空格或不间断空格，换成普通空格" : "") };
  }
  if (refs.size > 1) return { problem: `一条消息只能点名一个 PR，这条写了 ${refs.size} 个：${[...refs].join("、")}；请分开发` };
  return refs.size ? { ref: [...refs][0]! } : null;
}
export type SessionMessageCommand = z.infer<(typeof sessionMessageCommands)[number]>;
export type SessionMessageState = "queued" | "processing" | "replied" | "completed_without_reply" | "failed" | "unknown" | "cancelled" | "manual_pending";
/** `bounded_unread` is a system note that the native reply exceeded the bounded read, not reply text. */
export type SessionMessageResponseKind = "native" | "bounded_unread";
export interface SessionMessageRecord {
  reviewNominatorClass?: "leader" | "requirements";
  projectId: string; id: string; operationId: string; target: SessionTarget; senderActorId: string;
  /** Where the sender's principal came from when the message was posted (`Principal.origin`): `hub` only for an identity the Hub signed; absent for this machine's own identities and for every message stored before this field existed. Fixed at posting, never inferred from the actor ID (Task db48f6cd). */
  senderOrigin?: "hub";
  /** Added when the message is read for the page: the class of the sender as the receiving Session was told (user, leader, requirements, session, system, hub, service, unknown). Not stored. */
  senderClass?: string;
  content: string; context: { taskId: string; taskRevisionId: string } | null;
  replyToMessageId: string | null; state: SessionMessageState; version: number;
  /** Set when a Run stop made this queued message superseded; it is not delivered until its sender confirms it (or cancels it). */
  supersededAt?: string | null; supersededConfirmedAt?: string | null;
  blockedReason: string | null;
  /** Set when the provider had no room for an earlier try of this message (see RateLimitedAttempt): it is not sent again before this time. */
  retryAt?: string | null;
  readReceipt: { actorId: string; evidence: string; at: string } | null;
  createdAt: string; updatedAt: string;
}
export type SessionMessageProcessingState = "dispatching" | "running" | "unknown" | "completed" | "failed";
/**
 * failureCategory of a message that native history proved never started (failNeverStarted). The coordinator writes it from
 * its own check of native history; it is not a native error, so readers must not show it as one. The processing keeps its
 * bound Turn id, if any, for the record. The message did no work and is not resent.
 */
export const NEVER_STARTED_FAILURE_CATEGORY = "never_started";
/** failureCategory of a message its engine turned away before anything began (no native Turn). Like the one above it is not a native error. */
export const REFUSED_AT_START_FAILURE_CATEGORY = "refused_at_start";
export interface SessionMessageProcessing {
  projectId: string; id: string; messageId: string; sessionId: string; operationId: string;
  state: SessionMessageProcessingState; nativeTurnId: string | null; response: string | null;
  responseKind: SessionMessageResponseKind;
  /** Legacy field name retained for immutable processing records; new values identify the full Session admission profile. */
  failure: string | null;
  /**
   * Native failure category (RuntimeTurnFailure.category) when the Turn failed with a classified native error; or
   * NEVER_STARTED_FAILURE_CATEGORY when native history proved the Turn never started, which is not a native error.
   * Null when the Turn ended without a classified native error.
   */
  failureCategory?: string | null;
  nativeStartObservedAt?: string | null;
  readOnlyPolicyFingerprint?: string | null; receiverActorId?: string | null;
  /** Fixed Role/Skill read instructions captured before the first native start. */
  roleContext?: string | null;
  /** Fixed by the same transaction as the original processing's native-start permit. */
  nativeEnvironmentEpoch?: number | null;
  preTurnProof?: PreTurnProof | null;
  /** Durable one-shot request. An attempted native interrupt is never replayed after a lost response. */
  interruptOperationId?: string | null; interruptActorId?: string | null;
  interruptReason?: string | null; interruptRequestedAt?: string | null; interruptAttemptedAt?: string | null;
  version: number; startedAt: string; updatedAt: string;
}
/** Immutable reviewer evidence for stopping one original processing after external host inspection. */
export interface SessionMessageManualStopEvidence {
  projectId: string; messageId: string; processingId: string; sessionId: string; nativeTurnId: string;
  preflightId: string;
  operationId: string; actorId: string; reason: string; priorFailure: string | null;
  oldCoordinatorPid: number; oldNativePid: number;
  oldCoordinatorStartIdentity: string; oldNativeStartIdentity: string;
  exitEvidenceRef: string; exitEvidenceHash: string;
  observedNativeStatus: "inProgress" | "interrupted" | "failed";
  observedThreadStatus: "idle" | "notLoaded"; observedItemCount: number; observedItemIdsHash: string;
  recordedAt: string;
}
/** Immutable OS and DB identity anchor captured before the original owner stops. */
export interface SessionMessageManualStopPreflight {
  projectId: string; messageId: string; preflightId: string; processingId: string; sessionId: string;
  nativeTurnId: string; nativeThreadId: string; messageVersion: number; processingVersion: number;
  host: string; capturedByActorId: string; listenPort: number;
  oldCoordinatorPid: number; oldCoordinatorStartIdentity: string;
  oldNativePid: number; oldNativeStartIdentity: string;
  preStopEvidenceJson: string; preStopEvidenceHash: string;
  captureFileRef: string; captureFileHash: string; capturedAt: string;
}
/** A separate, explicit ordinary-conversation grant. Business queue or Loop quotas do not satisfy it. */
export interface SessionMessageDispatchGrant {
  projectId: string; sessionId: string; senderActorId: string; receiverRoleId: string; receiverActorId: string;
  /** Omitted means no cumulative ordinary-message turn limit. Existing explicit limits stay finite. */
  cwd: string; maxTurns?: number | undefined; enabled: boolean;
  /** Connector execution is admitted only with this exact, current source binding and mode. */
  connector?: { mode: "standard" | "restricted"; bindingId: string; routeVersion: number;
    epoch: number; policyHash: string };
}

export function ordinaryMessageBudget(used:number,maxTurns:number|undefined){
  if(!Number.isSafeInteger(used)||used<0)throw new Error('Invalid ordinary message usage');
  if(maxTurns!==undefined&&(!Number.isSafeInteger(maxTurns)||maxTurns<1))
    throw new Error('Invalid ordinary message limit');
  return {used,limit:maxTurns??null,remaining:maxTurns===undefined?null:Math.max(0,maxTurns-used)};
}
export interface SessionMessageReader {
  /** Recheck persisted source and route. Transaction implementations lock both rows. */
  assertCurrentConnectorSource?(messageId: string, grant: NonNullable<SessionMessageDispatchGrant["connector"]>): Promise<void>;
  getSessionMessage(id: string): Promise<SessionMessageRecord | null>;
  getSessionMessages?(ids: string[]): Promise<SessionMessageRecord[]>;
  listSessionMessages(target: SessionTarget, limit: number, cursor?: string): Promise<{ items: SessionMessageRecord[]; nextCursor: string | null }>;
  /** Optional batch read used to build a conversation page without N+1 requests. */
  listSessionMessageProcessing?(messageIds: string[]): Promise<SessionMessageProcessing[]>;
  listPendingSessionMessages(limit: number, offset?: number): Promise<SessionMessageRecord[]>;
  getSessionMessageProcessing(messageId: string): Promise<SessionMessageProcessing | null>;
  getSessionMessageManualStopEvidence(messageId: string): Promise<SessionMessageManualStopEvidence | null>;
  getSessionMessageManualStopPreflight(messageId: string): Promise<SessionMessageManualStopPreflight | null>;
  countSessionMessageTurns(sessionId: string, senderActorId: string): Promise<number>;
  mustYieldBusiness(sessionId:string):Promise<boolean>;
  hasActiveSessionMessage(sessionId:string):Promise<boolean>;
}
export interface ResumeRefusalReceipt {
  attempt: number; connectionId: string; requestId: number; inputHash: string;
}
/** One try of a message that the provider refused for lack of room. The message itself goes on; this keeps what that try was. */
export interface RateLimitedAttempt {
  category: string; failure: string; retryAt: string; failedAt: string; blockedReason: string;
}
export interface SessionMessageTransaction extends SessionMessageReader {
  /** How many tries of this message the provider refused for lack of room. */
  countRateLimitedAttempts?(messageId: string): Promise<number>;
  /**
   * Archive the current, running processing and put its message back in the queue under the same message ID, to be sent as a new
   * operation after `retryAt`. False when the processing carries evidence that must stay with it (a direct input, a stop, a resume receipt).
   */
  requeueRateLimitedMessage?(message: SessionMessageRecord, processing: SessionMessageProcessing, attempt: RateLimitedAttempt): Promise<boolean>;
  /** Fence a negative history observation against a writer settling the original dispatch. */
  tryLockMessageHistory?(messageId: string): Promise<boolean>;
  recordResumeRefusal(processing: SessionMessageProcessing, receipt: ResumeRefusalReceipt): Promise<boolean>;
  insertSessionMessage(value: SessionMessageRecord): Promise<void>;
  updateSessionMessage(value: SessionMessageRecord, expectedVersion: number): Promise<void>;
  insertSessionMessageProcessing(value: SessionMessageProcessing): Promise<void>;
  updateSessionMessageProcessing(value: SessionMessageProcessing, expectedVersion: number): Promise<void>;
  insertSessionMessageManualStopEvidence(value: SessionMessageManualStopEvidence): Promise<void>;
  markSessionMessageInterruptAttempted(messageId: string, operationId: string, expectedVersion: number, at: string): Promise<boolean>;
  insertSessionMessageReadReceipt(messageId: string, actorId: string, evidence: string, at: string): Promise<void>;
  setSessionMessageBlockedReason(messageId:string,reason:string|null):Promise<void>;
  /** The sender lifts the superseded mark of its queued message; the mark and who lifted it stay on the row. */
  confirmSessionMessageSuperseded(messageId:string,actorId:string,at:string):Promise<void>;
  markSessionMessageSettled(sessionId:string,messageId:string,at:string):Promise<void>;
  /** Includes unresolved Task Runs and ordinary processing; close also checks queued messages. */
  assertSessionVacant(sessionId: string, includeQueued?: boolean): Promise<void>;
  /** Lock the source Task and reject a linked todo whose fixed revision is no longer current. */
  assertCurrentLeaderSource(messageId: string): Promise<void>;
}

/** Stable cause a Session gives for not taking a message (send capability and the post refusal share it). */
export type SessionSendBlockCode = "SESSION_NEEDS_WAKE" | "SESSION_STARTING" | "SESSION_NO_THREAD" | "SESSION_CLOSING" | "SESSION_CLOSED" | "SESSION_STATE_UNKNOWN";
/**
 * Why an owned Session cannot take a message right now, from its runtime state: "reserved" and "no record" need waking first, "creating" only needs a
 * moment, "closing" and "closed" will not come back by themselves, "unknown" needs checking. A ready Session with a bound native Thread returns null.
 */
export function sessionSendBlock(state: string | null | undefined, hasNativeThread = true): { code: SessionSendBlockCode; reason: string } | null {
  switch (state) {
    case "ready": return hasNativeThread ? null : { code: "SESSION_NO_THREAD", reason: "此会话已就绪但还没有绑定原生线程，需先唤醒（准备）后才能收消息。" };
    case "reserved": return { code: "SESSION_NEEDS_WAKE", reason: "此会话已预留但尚未启动，需先唤醒后才能收消息。" };
    case "creating": return { code: "SESSION_STARTING", reason: "此会话正在启动，就绪后即可发消息。" };
    case "closing": return { code: "SESSION_CLOSING", reason: "此会话正在关闭，不能再收消息。" };
    case "closed": return { code: "SESSION_CLOSED", reason: "此会话已关闭，不能再收消息。" };
    case "unknown": return { code: "SESSION_STATE_UNKNOWN", reason: "此会话的运行状态未能确认，需先核对；确认前不能发消息。" };
    default: return { code: "SESSION_NEEDS_WAKE", reason: "此会话还没有运行记录，需先唤醒（准备）后才能收消息。" };
  }
}
/**
 * Why a stopped or recovering Session starts no new Turn, for the person waiting: `reason` says what is so and what it takes,
 * `action` what then happens to words that were kept, `canRelease` whether releasing the Session now would do anything.
 * A client offers the release exactly when `canRelease` is true, never by reading the code.
 */
export interface RecoveryHold { code: "PROVIDER_HELD" | "RECOVERY_BLOCKED" | "RECOVERY_IN_PROGRESS" | "TURN_UNSETTLED"; reason: string; action: string;
  canRelease: boolean;
  /**
   * It gets going again without anybody doing anything. Never together with `canRelease`, and never where the service can only be read. Absent: somebody has to
   * act, or an older service that does not say; the words tell, so a client shows them and does not conclude that it stays stopped.
   */
  recovers?: true;
  /**
   * Only with `PROVIDER_HELD`: what the model service is paused for, also where the service can only be read. Absent: a reason without a name here, or an
   * older service.
   */
  pausedFor?: "quota" | "login";
  /** The model service itself is the cause, so another Session of the same provider would be stopped too. */
  providerWide?: true }
/** `held`: null while the Session's own gate is open. `pausedFor` also then: the paused model service starts nothing in it either. */
export type SessionStop = { held: RecoveryHold | null } & Pick<RecoveryHold, "pausedFor">;
/**
 * `phase` of the Session's recovery gate (null: no gate); `causeState` and `failureCategory` of what closed it (an `unknown`
 * outcome must be checked first: a release is refused until it is); `selfReleasing`: the service
 * opens this gate by itself, for want of room; `settled`: it does so because the outcome of what closed it is clear by now; `unreleasable`: what else a release is refused for, a failed Task claim awaiting a retry decision
 * or unconfirmed model settings; `providerHold`: category of the active hold on the Session's provider, if any. Null when the gate
 * is open. A spent quota or a lost login comes first: releasing the Session would not help while it lasts. `readOnly`: see whileReadOnly.
 */
export function recoveryHold(value: RecoveryGate & { readOnly?: boolean }): RecoveryHold | null {
  const held = holdOf(value);
  return held && whileReadOnlyHeld(held, value.readOnly);
}
/**
 * What is said of a wait that the service ends by itself (a gate it opens, a release under way, a Turn it checks, a message it sends again), also where it
 * was saved as a waiting reason, as it is where the service can only be read until another version is installed (its database is newer): nothing goes on
 * there. Without the words for Session and release, for the desktop app shows such a sentence as written (apps/desktop, pages/agent/words.ts).
 */
export function whileReadOnly<T extends string | null | undefined>(words: T, readOnly: boolean | undefined): T {
  if (readOnly && words) for (const [said, now, then] of [
    [/会话暂停着，会自动恢复。/, "先停着。", "恢复"], [/(?:引擎接上后)?会话(?:几分钟内)?会自动恢复。/, "", "恢复"],
    [/会话已经放行，正在恢复。/, "已经让它接着做了，还没恢复好。", "接着恢复"], [/正在核对.*?要你放行。/, "还没核对完。", "接着核对"],
    [/正在核对；话已经排队。/, "还没核对完；话已经排队。", "接着核对"], [/正在核对。/, "还没核对完。", "接着核对"],
    // With its code: a client has its own words for that one, and they say that the message is sent soon.
    [/^DRAINING: 实例正在收尾，暂不开始新的消息轮次；收尾结束后按顺序送达。/, "服务停下以前没来得及送。", "按顺序送达"],
    [/，[^，]+后自动重发，不用处理。/, "。", "重发"], [/，会自动再试。/, "。", "再试"],
  ] as const) if (said.test(words)) return words.replace(said, `${now}这个服务现在只能看，要等装上新版才会${then}。`) as T;
  return words;
}
/** What goes with a reason wherever it is told: at a seat, of words that wait, and of a direct input. */
export const holdMarks = (held: Pick<RecoveryHold, "recovers" | "pausedFor">): Pick<RecoveryHold, "recovers" | "pausedFor"> =>
  ({ ...(held.recovers ? { recovers: true } : {}), ...(held.pausedFor ? { pausedFor: held.pausedFor } : {}) });
/** The same of a reason with its marks, also one that was kept while the service could still write: where it can only be read, nothing gets going by itself. */
export function whileReadOnlyHeld<T extends { reason: string; recovers?: true }>(held: T, readOnly: boolean | undefined): T {
  if (!readOnly) return held;
  const { recovers: _recovers, ...said } = held;
  return { ...said, reason: whileReadOnly(held.reason, true) } as T;
}
interface RecoveryGate { phase: string | null | undefined; causeState?: string | null; failureCategory?: string | null;
  selfReleasing?: boolean; settled?: "completed" | "never_began" | "other_account" | null; unreleasable?: "retry_decision" | "model_settings" | null; providerHold?: string | null;
  /** That one, minutes after it should have been open: the resume was refused, or the runtime is not back. */
  roomOverdue?: boolean;
  /** A lost Codex child cut the last Turn off; the service opens the gate by itself once the child is back (migration 214). */
  childLossReleasing?: boolean;
  /** The gate belongs to a claimed Task: once it goes on, it comes to the acceptance, and a person decides that. */
  claimed?: boolean;
  /** Why the message that goes first when the gate opens waits (its saved reason); one that needs somebody holds up all behind it. */
  pinnedWait?: string | null }
/** What a paused model service is paused for, where the reason has a name here (RecoveryHold.pausedFor). */
export const pausedForOf = (category: string | null | undefined): Pick<RecoveryHold, "pausedFor"> =>
  category === "quota_exhausted" ? { pausedFor: "quota" } : category === "authentication_failed" ? { pausedFor: "login" } : {};
function holdOf(value: RecoveryGate): RecoveryHold | null {
  if (!value.phase || value.phase === "open") return null;
  const after = "恢复后，话会按先后顺序自动送过去。";
  const wait = (code: RecoveryHold["code"], reason: string, action = after): RecoveryHold => ({ code, reason, action, canRelease: false });
  // Only what it takes to the end: a person's decision that comes next, or first, is still a person's.
  const alone = !value.claimed && clearsByItself(value.pinnedWait);
  const itself = (code: RecoveryHold["code"], reason: string): RecoveryHold => ({ ...wait(code, reason), ...(alone ? { recovers: true } : {}) });
  if (value.providerHold) return { ...wait("PROVIDER_HELD", value.providerHold === "authentication_failed"
    ? "模型服务的登录失效了，会话停着，要请实例管理员先处理登录。" : "模型额度用完了，会话停着，要先等额度恢复。"), providerWide: true, ...pausedForOf(value.providerHold) };
  if (value.phase === "awaiting_acceptance") return wait("RECOVERY_IN_PROGRESS", "会话在等交付验收。", "验收通过后，话会按先后顺序自动送过去。");
  if (value.phase !== "blocked") return itself("RECOVERY_IN_PROGRESS", "会话已经放行，正在恢复。");
  if (value.settled) return itself("RECOVERY_BLOCKED", value.settled === "completed" ? "上一轮已经做完了，会话会自动恢复。"
    : value.settled === "other_account" ? "上一轮的额度用完了，已经换了别的模型，会话会自动恢复。"
    : "上一轮没有跑起来，会话几分钟内会自动恢复。那条消息没有做，也不会重发，需要的话请再说一次。");
  if (value.causeState === "unknown") return wait("RECOVERY_BLOCKED", "会话停住了：上一轮结果不明，要先核对。", "核对清楚后，话才能按先后顺序送过去。");
  if (value.selfReleasing) return { ...itself("RECOVERY_BLOCKED", "模型服务一时没有容量，会话暂停着，会自动恢复。"), providerWide: true };
  // The interrupted message itself is not sent again (only a service without room is a case for that): its sender says it again if needed.
  if (value.childLossReleasing) return itself("RECOVERY_BLOCKED", "Codex 引擎进程断开，打断了上一轮；引擎接上后会话会自动恢复。被打断的那一轮不会重做（消息不重发，Run 不重跑），需要的话请再说一次。");
  if (value.unreleasable) return wait("RECOVERY_BLOCKED", value.unreleasable === "retry_decision"
    ? "会话停住了：一项任务失败了，要先在会话页决定是否重试。" : "会话停住了：它的模型设置还没确认，要先在会话页核对。",
    "处理好以后，话会按先后顺序送过去。");
  const reason = value.roomOverdue ? "会话上次因模型服务没有容量停住了，到点没自己恢复，要放行。"
    : value.failureCategory === "quota_exhausted" ? "会话上次因模型额度用完停住了，确认额度恢复后要放行。"
    : value.failureCategory === "authentication_failed" ? "会话上次因模型服务登录失效停住了，确认登录恢复后要放行。"
      : "会话停住了，要放行。";
  return { code: "RECOVERY_BLOCKED", reason, action: "放行这个会话，话会按先后顺序自动送过去。", canRelease: true };
}
/** How the pump notes a Turn it is still checking; the lead of those waiting reasons. */
export const WAIT_FOR_UNDATED_TURN = "等待原生终态核对";
/**
 * A Turn that ended without a completion time (the service was killed under it) is settled only after its thread stays quiet
 * (session-messages/pump.ts, reconcileUndatedFailure). Until then it still counts as running. `note` is what the pump saved on
 * the message; null when it says nothing of the kind, including a Turn that has not ended.
 */
export function unsettledTurn(note: string | null | undefined): RecoveryHold | null {
  const lead = `${WAIT_FOR_UNDATED_TURN}：`;
  if (!note?.startsWith(lead)) return null;
  const rest = note.slice(lead.length), ended = /^原轮次已(失败|中断)/.exec(rest)?.[1];
  if (!ended && !rest.startsWith("原生线程仍在活动") && !rest.startsWith("无法确认原生线程")) return null;
  return { code: "TURN_UNSETTLED", canRelease: false,
    reason: ended ? `上一轮${ended === "失败" ? "出错停了" : "中断了"}，正在核对，最多等约 10 分钟，之后会话会停住，要你放行。`
      : "上一轮中断了，正在核对它是否真的停了，核对完会话会停住，要你放行。",
    action: "核对完放行这个会话，话会按先后顺序送过去。" };
}

/** Machine-readable lead of a saved waiting reason ("CODE: text", also with a full-width colon); null for a free-text reason. */
export function waitCodeOf(reason: string | null | undefined): string | null {
  const match = /^([A-Z][A-Z0-9_]{2,})\s*[:：]/.exec(reason ?? "");
  return match ? match[1]! : null;
}
/**
 * The waits that are about the instance, the provider or what else the Session does, never about the message: the instance winds down, its
 * engine is not ready, the provider is paused, the Session is busy, a command of the Turn that was stopped still runs. Afterwards the message goes out by itself, in the place it has.
 */
export const PASSING_WAITS = ["DRAINING", "RUNTIME_NOT_READY", "NATIVE_STARTS_UNAVAILABLE", "PROVIDER_HELD", "SESSION_BUSY", "SESSION_INPUT_BUSY", "COMMANDS_STILL_RUNNING"] as const;
export const isPassingWait = (reason: string | null | undefined): boolean => (PASSING_WAITS as readonly (string | null)[]).includes(waitCodeOf(reason));
/**
 * Nobody has to act on the message: it has no saved reason, one that passes, a time at which it is sent again (RATE_LIMITED), or only the closed
 * gate of its Session (RECOVERY_BLOCKED), which says nothing of the message itself.
 */
export const clearsByItself = (reason: string | null | undefined): boolean =>
  !reason || isPassingWait(reason) || ["RATE_LIMITED", "RECOVERY_BLOCKED"].includes(waitCodeOf(reason) ?? "");
