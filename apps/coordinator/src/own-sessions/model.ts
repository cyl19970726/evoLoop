import type { CommandResult, Principal } from "@evoloop/contracts";
import type { OwnSessionChoice, OwnSessionModelChange, OwnSessionModelNow, OwnSessionRecord, OwnSessionStore, OwnSessionTurnEnd } from "@evoloop/contracts/own-session-store";
import { ownSessionModelRefusals, ownSessionOldModelSpent, type OwnSession, type OwnSessionModel, type OwnSessionModelRequest } from "@evoloop/contracts/own-sessions";
import { DomainError, type Reader, type UnitOfWork } from "@evoloop/contracts/ports";
import { QUOTA_SPENT_SUMMING_UP, type RuntimeModelList, type RuntimeProvider } from "@evoloop/contracts/runtime";
import type { SessionRecoveryCommand } from "@evoloop/contracts/session-recovery";
import { KNOWN_REASONING_EFFORTS } from "@evoloop/core";

/**
 * Another model, or how deep it thinks, for an own Session that is there (docs/architecture/own-sessions.md §6). What its Turns are asked with is its execution
 * profile, changed by the command everybody uses; the record keeps what was asked for and what came of it, and follows the profile when somebody else changes it.
 */
export interface OwnSessionModelDeps {
  uow: UnitOfWork;
  execute(principal: Principal, command: Record<string, unknown>): Promise<CommandResult>;
  refresh(): Promise<void>;
  newId(): string;
  nudge(): void;
  /** The engine's own list; null when this instance does not drive it. Absent: nobody can ask. */
  models?(runtime: RuntimeProvider): Promise<RuntimeModelList | null>;
  /** What only the engine can tell about a change, asked before it is saved; throws why not. */
  preflightModel?(principal: Principal, command: Extract<SessionRecoveryCommand, { type: "runtime.session.executionProfile.revise" }>): Promise<void>;
  /** Whether the engine has anything of a Turn but the words it was asked with. */
  answered?(projectId: string, sessionId: string, nativeTurnId: string): Promise<boolean>;
}
export interface ModelLevels { efforts: string[]; defaultEffort: string | null }

/** How long a request waits for the engine's list. What is offered without it is the models alone. */
const LIST_MS = 3_000;
/** A Session is between two states for a moment, as while words are on their way to the engine: tried again this often, this long. */
const AGAIN_MS = 300, AGAIN_FOR_MS = 3_000;
const PASSING = ["SESSION_BUSY", "VERSION_CONFLICT", "EXECUTION_PROFILE_CONFLICT"];
/** Failures that are the model's own, or its account's: another one may well answer. */
const OF_THE_MODEL: Record<string, (name: string) => string> = {
  unsupported_model: name => `这个账号用不了 ${name}`,
  provider_rejected: name => `${name} 那边没有接受`,
  quota_exhausted: name => `${name} 的额度用完了`,
  context_window_exceeded: name => `前面的话太长，${name} 装不下`,
};
const ENGINE: Record<RuntimeProvider, string> = { codex: "Codex", claude: "Claude" };
const fail = (code: string, message: string): never => { throw new DomainError(code, message); };
const known = (level: string | null | undefined) => level && KNOWN_REASONING_EFFORTS.has(level) ? level : null;
const same = (a: { model: string; effort: string | null }, b: { model: string; effort: string | null }) => a.model === b.model && a.effort === b.effort;
const chosen = (record: OwnSessionRecord): OwnSessionChoice => ({ model: record.model, name: record.modelName, effort: record.effort });
const store = (reader: { ownSessions?: unknown }) => reader.ownSessions as OwnSessionStore;
const pendingIn = (change: OwnSessionModelChange | null) => change && !change.refused ? change : null;

/** Why a change was not saved, in the owner's words. */
function inWords(error: unknown): unknown {
  if (!(error instanceof DomainError)) return error;
  const as = (message: string, code = error.code) => new DomainError(code, message, error.currentVersion);
  switch (error.code) {
    case "EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED": return as("第一轮做完才能换。", ownSessionModelRefusals.firstTurn);
    case "SESSION_BUSY": return as("没换成：它正要开始一轮，过几秒再点。");
    case "VERSION_CONFLICT": case "EXECUTION_PROFILE_CONFLICT": return as("没换成：这个会话刚刚变过，再看一眼。");
    case "RUNTIME_READ_UNAVAILABLE": case "RUNTIME_UNAVAILABLE": return as("没换成：引擎现在连不上，稍后再试。");
    case "SESSION_NOT_READY": return as("没换成：这个会话还没准备好，稍后再试。");
    case "RECOVERY_BLOCKED": case "PROFILE_ACTIVATION_UNRESOLVED": case "PROFILE_NOT_ACTIVE": return as("没换成：它还在处理上一件事，稍后再试。");
    case "FORBIDDEN": return as("没换成：这个会话没有用这个模型的授权。");
    default: return as(`没换成：${error.message.slice(0, 400)}`);
  }
}

export class OwnSessionModelWork {
  /** What was said once about a Session whose engine did not take a model and that could not be put back yet. */
  private readonly told = new Set<string>();
  constructor(private readonly deps: OwnSessionModelDeps) {}

  /** What the engine says a model takes; null for one it does not list. The whole is null when its list cannot be had now. */
  async levels(runtime: RuntimeProvider): Promise<((model: string) => ModelLevels | null) | null> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), LIST_MS); timer.unref?.(); });
    const list = await Promise.race([Promise.resolve(this.deps.models?.(runtime)).catch(() => null), late]).finally(() => clearTimeout(timer));
    if (!list || list.status === "unavailable") return null;
    return model => {
      const option = list.options.find(value => value.model === model) ?? list.options.find(value => value.resolvedModel === model);
      return option ? { efforts: option.supportedReasoningEfforts.filter(level => known(level)), defaultEffort: known(option.defaultReasoningEffort) } : null;
    };
  }
  async offered<T extends OwnSessionModel>(models: T[]): Promise<Array<T & Partial<ModelLevels>>> {
    const lists = new Map(await Promise.all([...new Set(models.map(value => value.runtime))].map(async runtime => [runtime, await this.levels(runtime)] as const)));
    return models.map(value => ({ ...value, ...lists.get(value.runtime)?.(value.model) }));
  }
  /** The level a model that is asked for `asked` runs with. A Codex Thread keeps the one it was told last, so there the model's default is named. */
  private levelFor(runtime: RuntimeProvider, levels: ModelLevels | null, asked: string | null, current: string | null): string | null {
    if (asked !== null && levels?.efforts.includes(asked)) return asked;
    if (runtime === "claude") return null;
    return levels?.defaultEffort ?? (current === null || !levels?.efforts.length || levels.efforts.includes(current) ? current : levels.efforts[0]!);
  }

  private read<T>(record: OwnSessionRecord, action: (reader: Reader) => Promise<T>) { return this.deps.uow.read(record.projectId, action); }

  /** What clients see of it. `now`: what the Session's profile says; null while it has none. */
  shown(record: OwnSessionRecord, now: OwnSessionModelNow | null): Pick<OwnSession, "model" | "effort" | "next" | "modelProblem" | "modelRefused"> {
    const change = record.modelChange, waits = pendingIn(change), of = ({ model, name }: OwnSessionChoice) => ({ model, name, runtime: record.runtime });
    // The next words go by the profile, whatever the record has come to know of it.
    const next = now ? { model: now.model, name: this.nameOf(record, now.model), effort: now.effort } : chosen(record);
    const runs = waits && now && !now.begun ? waits.from : next;
    return { model: of(runs), effort: runs.effort, next: same(runs, next) ? null : { model: of(next), effort: next.effort },
      modelProblem: change?.refused?.why ?? null, modelRefused: change?.refused ? { model: of(change.to), effort: change.to.effort, code: change.refused.code } : null };
  }
  private nameOf(record: OwnSessionRecord, model: string): string {
    return [chosen(record), record.modelChange?.from, record.modelChange?.to].find(value => value?.model === model)?.name ?? model;
  }

  /** What is to be changed, before anything is: refused with why not, and nothing done. */
  target(record: OwnSessionRecord, offered: readonly OwnSessionModel[], request: OwnSessionModelRequest): OwnSessionModel {
    if (record.state === "preparing") fail(ownSessionModelRefusals.firstTurn, "第一轮做完才能换。");
    if (record.state !== "open") fail("INVALID_STATE", record.state === "kept" ? "这个会话先留着，点“接着做”以后再换。" : record.state === "failed" ? "这个会话没建起来，换不了。" : "这个会话正在结束或者已经结束，换不了。");
    if (record.version !== request.expectedVersion) fail("VERSION_CONFLICT", "这个会话刚刚变过，再看一眼。");
    // The one it has may be asked for with another effort, also when the project offers it no more.
    const target = offered.find(value => value.model === request.model) ?? (request.model === record.model ? { model: record.model, name: record.modelName, runtime: record.runtime } : null)
      ?? fail(ownSessionModelRefusals.notOffered, "这个模型没有开放。");
    if (target.runtime !== record.runtime) fail(ownSessionModelRefusals.otherRuntime, `这个会话是 ${ENGINE[record.runtime]} 的，换成 ${target.name} 要另开一个会话。`);
    return target;
  }
  /** The level that will be used, which is another than asked for where the model does not take that one. */
  async effort(record: OwnSessionRecord, target: OwnSessionModel, asked: string | null): Promise<string | null> {
    const now = await this.read(record, reader => store(reader).modelNow(record.sessionId)), current = now ? now.effort : record.effort;
    if (target.model === (now?.model ?? record.model) && asked === current) return current;
    if (asked === null && target.runtime === "claude") return null;
    const levels = await this.levels(target.runtime) ?? fail("MODEL_CATALOG_UNAVAILABLE", "没换成：现在读不到引擎的模型列表，稍后再试。");
    return this.levelFor(target.runtime, levels(target.model), asked, current);
  }
  /** Has the Session's next Turn asked with it. Done already, it does nothing: what stands on the Session is what counts. */
  async revise(principal: Principal, record: OwnSessionRecord, model: string, effort: string | null, reason: string): Promise<void> {
    for (const until = Date.now() + AGAIN_FOR_MS; ;) {
      const session = await this.read(record, reader => reader.getRuntimeSession(record.sessionId)), head = session?.executionProfile?.revision;
      if (!session || !head) return fail("SESSION_NOT_READY", "没换成：这个会话还没准备好，稍后再试。");
      const had = head.reasoningEffort ?? null;
      if (head.model === model && had === effort) return;
      const command = { type: "runtime.session.executionProfile.revise" as const, projectId: record.projectId, operationId: this.deps.newId(), sessionId: session.id, expectedVersion: session.version,
        expectedExecutionProfileRevisionId: head.revisionId, model, ...(effort !== null || had !== null ? { reasoningEffort: effort } : {}), sandbox: "danger-full-access" as const, approvalPolicy: "never" as const,
        reason, evidenceRef: `own-session:${record.id}` };
      try {
        await this.deps.preflightModel?.(principal, command);
        const result = await this.deps.execute(principal, command);
        if (result.status === "applied") return;
        throw new DomainError(result.code, result.message);
      } catch (error) {
        if (!(error instanceof DomainError && PASSING.includes(error.code)) || Date.now() > until) throw inWords(error);
      }
      await new Promise(resolve => { setTimeout(resolve, AGAIN_MS); });
    }
  }
  /** The record after the owner's change was saved on the Session, in the transaction that writes it. */
  async after(record: OwnSessionRecord, target: OwnSessionModel, reader: Pick<Reader, "ownSessions">): Promise<OwnSessionRecord> {
    const now = await store(reader).modelNow(record.sessionId) ?? fail("SESSION_NOT_READY", "没换成：这个会话还没准备好，稍后再试。");
    const waits = pendingIn(record.modelChange), answered = !!waits && (await store(reader).turnsSince(record.sessionId, waits.at)).some(turn => turn.state === "completed");
    // Changed again before the last one was answered with: what goes back, if it has to, is still the one that answered last.
    const from = waits && !answered ? waits.from : chosen(record), to = { model: now.model, name: now.model === target.model ? target.name : this.nameOf(record, now.model), effort: now.effort };
    return { ...record, model: to.model, modelName: to.name, effort: to.effort, modelChange: same(from, to) ? null : { from, to, at: now.since, refused: null } };
  }

  /**
   * One look at an open Session: whether the model asked for last has answered, or the engine did not take it. Then the Session goes back to the one that
   * answered before, and takes words again. Returns what is to be written on the record; null when nothing is.
   */
  async follow(record: OwnSessionRecord, owner: () => Promise<Principal | null>): Promise<Partial<OwnSessionRecord> | null> {
    const waits = pendingIn(record.modelChange);
    const { now, turns } = await this.read(record, async reader => ({ now: await store(reader).modelNow(record.sessionId), turns: waits ? await store(reader).turnsSince(record.sessionId, waits.at) : [] }));
    if (!now) return null;
    if (waits) {
      if (turns.some(turn => turn.state === "completed")) return { modelChange: null };
      const refused = await this.refusal(record, waits, now, turns[0]);
      if (refused === "answered") return { modelChange: null };
      if (refused) return this.goBack(record, waits, now, turns[0], refused, owner);
    }
    if (same(now, record)) return null;
    // Changed by another way than this Session's own menu.
    const from = waits?.from ?? chosen(record), to = { model: now.model, name: this.nameOf(record, now.model), effort: now.effort };
    return { model: to.model, modelName: to.name, effort: to.effort, modelChange: same(from, to) ? null : { from, to, at: now.since, refused: null } };
  }
  private async refusal(record: OwnSessionRecord, { from, to }: OwnSessionModelChange, now: OwnSessionModelNow, last: OwnSessionTurnEnd | undefined): Promise<NonNullable<OwnSessionModelChange["refused"]> | "answered" | null> {
    const still = `没换成，还在用 ${from.name}`;
    if (now.rejected && same(now, to)) return { why: `${still}：引擎没有接受 ${to.name}。`, code: null };
    const why = last?.state === "failed" && !last.stopped && last.nativeTurnId && last.failureCategory ? OF_THE_MODEL[last.failureCategory] : undefined;
    if (!why) return null;
    // A Turn that got somewhere was with the new one: what stopped it then is no reason to go back.
    const answered = await this.deps.answered?.(record.projectId, record.sessionId, last!.nativeTurnId!).catch(() => null);
    if (answered === null) return null;
    if (answered) return "answered";
    if (last!.failure === QUOTA_SPENT_SUMMING_UP) return { why: `没换成：引擎要先让旧型号整理前面的话，旧型号没额度了。还在用 ${from.name}。`, code: ownSessionOldModelSpent };
    return { why: `${still}：${why(to.name)}。`, code: null };
  }
  /** In this order, so that a service that stops halfway goes on where it was: the Session, its gate, and last the record. */
  private async goBack(record: OwnSessionRecord, change: OwnSessionModelChange, now: OwnSessionModelNow, last: OwnSessionTurnEnd | undefined, refused: NonNullable<OwnSessionModelChange["refused"]>,
    owner: () => Promise<Principal | null>): Promise<Partial<OwnSessionRecord> | null> {
    const { from, to } = change, principal = await owner();
    if (!principal) return null;
    try {
      if (same(now, to)) {
        let effort = from.effort;
        if (effort === null && to.effort !== null && record.runtime === "codex") {
          const levels = await this.levels(record.runtime);
          if (!levels) return null;
          effort = this.levelFor(record.runtime, levels(from.model), null, to.effort);
        }
        await this.revise(principal, record, from.model, effort, "引擎没有接受新模型，换回原来的");
      }
      if (last) await this.openGate(principal, record);
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      const line = `Own Session ${record.id} could not go back to its model yet: ${error.code}`;
      if (!this.told.has(line)) { if (this.told.size > 500) this.told.clear(); this.told.add(line); console.warn(line); }
      return null;
    }
    const back = await this.read(record, reader => store(reader).modelNow(record.sessionId));
    // Another change came in between, by another way: that one stands, and the next look finds it.
    if (back?.model !== from.model) return { model: from.model, modelName: from.name, effort: from.effort, modelChange: null };
    return { model: back.model, modelName: from.name, effort: back.effort, modelChange: { ...change, refused } };
  }

  /**
   * Opens the Session's gate where a Turn closed it that failed for its model's sake: with another model there is no reason left to wait. Any other failure stays
   * with the person who looks at it. Where the quota of the model it has now is spent as well, the end of that pause opens it.
   */
  async openGate(principal: Principal, record: OwnSessionRecord): Promise<void> {
    const gate = await this.read(record, async reader => {
      const gate = await reader.recovery?.getRecoveryGate(record.sessionId);
      if (gate?.phase !== "blocked" || gate.causeKind !== "message" || !gate.causeId || gate.queueId || gate.claimId) return null;
      const turn = await reader.sessionMessages?.getSessionMessageProcessing(gate.causeId);
      if (turn?.state !== "failed" || turn.interruptOperationId || !OF_THE_MODEL[turn.failureCategory ?? ""]) return null;
      return await reader.recovery?.getHoldOfSession(record.sessionId) ? null : gate;
    });
    if (!gate) return;
    // Refused: somebody else decided first, or it is at work again.
    await this.deps.execute(principal, { type: "runtime.session.recovery.resume", projectId: record.projectId, operationId: this.deps.newId(), sessionId: record.sessionId,
      expectedVersion: gate.version, expectedCauseId: gate.causeId, resumeMessageId: gate.resumeMessageId, reason: "换了模型，接着做", evidenceRef: `own-session:${record.id}` });
  }
}
