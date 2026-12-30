import type { CommandResult, Principal } from "@evoloop/contracts";
import type { OwnSessionChoice, OwnSessionModelChange, OwnSessionModelNow, OwnSessionRecord, OwnSessionStore, OwnSessionTurnEnd } from "@evoloop/contracts/own-session-store";
import { ownSessionModelRefusals, ownSessionOldModelSpent, type OwnSession, type OwnSessionModel, type OwnSessionModelRequest } from "@evoloop/contracts/own-sessions";
import { DomainError, type Reader, type UnitOfWork } from "@evoloop/contracts/ports";
import { QUOTA_SPENT_SUMMING_UP, type RuntimeModelList, type RuntimeProvider } from "@evoloop/contracts/runtime";
import type { SessionRecoveryCommand, SessionRecoveryGate } from "@evoloop/contracts/session-recovery";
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
  /** For the names people know the models by. */
  configuration?(): Promise<{ ownSessions?: { projects: ReadonlyArray<{ projectId: string; models: readonly OwnSessionModel[] }> } | undefined }>;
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
/** A gate that did not open is not tried again before that. */
const OPEN_AGAIN_MS = 60_000;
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
const running = (turn: { state: string }) => turn.state !== "completed" && turn.state !== "failed";
const pendingIn = (change: OwnSessionModelChange | null) => change && !change.refused ? change : null;
/** What was asked for before the Session could take it. */
const askedIn = (record: OwnSessionRecord) => record.modelChange?.asked && !record.modelChange.refused ? record.modelChange : null;
/** The Session cannot take a change yet, and will. */
const NOT_YET: readonly string[] = [ownSessionModelRefusals.firstTurn, "SESSION_NOT_READY"];
/** Nor now, for something that passes: nothing the owner has to know of a change that is kept. */
const LATER: readonly string[] = [...PASSING, "RUNTIME_READ_UNAVAILABLE", "RUNTIME_UNAVAILABLE", "RECOVERY_BLOCKED", "PROFILE_ACTIVATION_UNRESOLVED", "PROFILE_NOT_ACTIVE"];

/** Why a change was not saved, in the owner's words. */
function inWords(error: unknown): unknown {
  if (!(error instanceof DomainError)) return error;
  const as = (message: string, code = error.code) => new DomainError(code, message, error.currentVersion);
  switch (error.code) {
    case "EXECUTION_PROFILE_ZERO_TURN_UNSUPPORTED": return as("第一轮开始了才换得上。", ownSessionModelRefusals.firstTurn);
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
  /** When a gate was last tried without anybody having pressed anything, by Session and by which closing of it. */
  private readonly tried = new Map<string, number>();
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

  /** The level that is asked for with a choice that names none, of a Session that has one (`levelFor`); undefined while the engine's list cannot be read. */
  private async standingEffort(record: OwnSessionRecord, choice: OwnSessionChoice, current: string | null): Promise<string | null | undefined> {
    if (choice.effort !== null || current === null || record.runtime !== "codex") return choice.effort;
    const levels = await this.levels(record.runtime);
    return levels ? this.levelFor(record.runtime, levels(choice.model), null, current) : undefined;
  }
  private read<T>(record: OwnSessionRecord, action: (reader: Reader) => Promise<T>) { return this.deps.uow.read(record.projectId, action); }

  /** What clients see of it. `now`: what the Session's profile says; null while it has none. */
  async shown(record: OwnSessionRecord, now: OwnSessionModelNow | null): Promise<Pick<OwnSession, "model" | "effort" | "next" | "modelProblem" | "modelRefused">> {
    const name = await this.names(record), change = record.modelChange, waits = pendingIn(change), of = ({ model, name }: OwnSessionChoice) => ({ model, name, runtime: record.runtime });
    // The next words go by the profile, whatever the record has come to know of it.
    const stands = now ? { model: now.model, name: name(now.model), effort: now.effort } : chosen(record), next = askedIn(record)?.to ?? stands, last = now?.last;
    // Until a Turn begins with it, what is in use is the one that runs, else the one it would go back to.
    const runs = !now || now.begun ? stands : last && running(last) ? { model: last.model, name: name(last.model), effort: last.effort } : waits ? this.standing(record, now, name) : stands;
    return { model: of(runs), effort: runs.effort, next: same(runs, next) ? null : { model: of(next), effort: next.effort },
      modelProblem: change?.refused?.why ?? null, modelRefused: change?.refused ? { model: of(change.to), effort: change.to.effort, code: change.refused.code } : null };
  }
  private async names(record: OwnSessionRecord): Promise<(model: string) => string> {
    const offered = (await this.deps.configuration?.())?.ownSessions?.projects.find(value => value.projectId === record.projectId)?.models.filter(value => value.runtime === record.runtime) ?? [];
    return model => [...offered, chosen(record), record.modelChange?.from, record.modelChange?.to].find(value => value?.model === model)?.name ?? model;
  }
  /** What the Session goes back to when the engine does not take what waits: the one that answered last. One that runs has yet to. */
  private standing(record: OwnSessionRecord, { last }: OwnSessionModelNow, name: (model: string) => string): OwnSessionChoice {
    const waits = pendingIn(record.modelChange);
    if (!waits) return chosen(record);
    // The one before this was still at work when it was changed again, and has answered since. One that failed says nothing the record did not know then.
    return last?.state === "completed" && !same(last, waits.from) ? { model: last.model, name: name(last.model), effort: last.effort } : waits.from;
  }

  /** What is to be changed, before anything is: refused with why not, and nothing done. */
  target(record: OwnSessionRecord, offered: readonly OwnSessionModel[], request: OwnSessionModelRequest): OwnSessionModel {
    if (record.state !== "open" && record.state !== "preparing") fail("INVALID_STATE", record.state === "kept" ? "这个会话先留着，点“接着做”以后再换。" : record.state === "failed" ? "这个会话没建起来，换不了。" : "这个会话正在结束或者已经结束，换不了。");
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
  /**
   * Has the Session's next Turn asked with it. Done already, it does nothing: what stands on the Session is what counts. `instead`: only as long as this one
   * stands there, and `asked`: only as long as the record still waits for it; false when not, and then nothing is done.
   */
  async revise(principal: Principal, record: OwnSessionRecord, model: string, effort: string | null, reason: string, instead?: { model: string; effort: string | null }, asked?: OwnSessionModelChange): Promise<boolean> {
    for (const until = Date.now() + AGAIN_FOR_MS; ;) {
      const { session, waits } = await this.read(record, async reader => ({ session: await reader.getRuntimeSession(record.sessionId), waits: asked && await store(reader).get(record.id) })), head = session?.executionProfile?.revision;
      // Changed back to the one that stands there, nothing shows on the Session: only the record says it.
      if (asked && !(waits && askedIn(waits) && waits.modelChange!.at === asked.at && same(waits.modelChange!.to, asked.to))) return false;
      if (!session || !head) return fail("SESSION_NOT_READY", "没换成：这个会话还没准备好，稍后再试。");
      const had = head.reasoningEffort ?? null;
      if (head.model === model && had === effort) return true;
      if (instead && !(head.model === instead.model && had === instead.effort)) return false;
      const command = { type: "runtime.session.executionProfile.revise" as const, projectId: record.projectId, operationId: this.deps.newId(), sessionId: session.id, expectedVersion: session.version,
        expectedExecutionProfileRevisionId: head.revisionId, model, ...(effort !== null || had !== null ? { reasoningEffort: effort } : {}), sandbox: "danger-full-access" as const, approvalPolicy: "never" as const,
        reason, evidenceRef: `own-session:${record.id}` };
      try {
        await this.deps.preflightModel?.(principal, command);
        const result = await this.deps.execute(principal, command);
        if (result.status === "applied") return true;
        throw new DomainError(result.code, result.message);
      } catch (error) {
        if (!(error instanceof DomainError && PASSING.includes(error.code)) || Date.now() > until) throw inWords(error);
      }
      await new Promise(resolve => { setTimeout(resolve, AGAIN_MS); });
    }
  }
  /** Has it on the Session, or says that the Session cannot take it yet: then it is kept (`keep`), and put there as soon as it can be (`follow`). */
  async put(principal: Principal, record: OwnSessionRecord, model: string, effort: string | null, reason: string, instead?: { model: string; effort: string | null }, asked?: OwnSessionModelChange): Promise<boolean> {
    if (record.state === "preparing") return false;
    try { return await this.revise(principal, record, model, effort, reason, instead, asked); }
    catch (error) { if (error instanceof DomainError && NOT_YET.includes(error.code)) return false; throw error; }
  }
  /** Kept also when it is what the record says: the Session may have been made with what was asked for before. */
  keep(record: OwnSessionRecord, target: OwnSessionModel, effort: string | null, at: string): OwnSessionRecord {
    return { ...record, modelChange: { from: pendingIn(record.modelChange)?.from ?? chosen(record), to: { model: target.model, name: target.name, effort }, at, refused: null, asked: true } };
  }
  /** What was kept, for a Session that has yet to be made: it is made with it, unless the project offers it no more. Null when nothing was. */
  settle(record: OwnSessionRecord, offered: readonly OwnSessionModel[]): Partial<OwnSessionRecord> | null {
    if (!askedIn(record)) return null;
    const { from, to, at } = record.modelChange!;
    if (to.model !== record.model && !offered.some(value => value.model === to.model && value.runtime === record.runtime))
      return { modelChange: { from: chosen(record), to, at, refused: { why: `没换成，还在用 ${record.modelName}：${to.name} 现在没有开放。`, code: null } } };
    return { model: to.model, modelName: to.name, effort: to.effort, modelChange: same(from, to) ? null : { from, to, at, refused: null } };
  }
  /** The record after the owner's change was saved on the Session, in the transaction that writes it. */
  async after(record: OwnSessionRecord, target: OwnSessionModel, reader: Pick<Reader, "ownSessions">): Promise<OwnSessionRecord> {
    const now = await store(reader).modelNow(record.sessionId) ?? fail("SESSION_NOT_READY", "没换成：这个会话还没准备好，稍后再试。");
    const name = await this.names(record), from = this.standing(record, now, name), to = { model: now.model, name: now.model === target.model ? target.name : name(now.model), effort: now.effort };
    return { ...record, model: to.model, modelName: to.name, effort: to.effort, modelChange: same(from, to) ? null : { from, to, at: now.since, refused: null } };
  }

  /**
   * One look at an open Session: whether the model asked for last has answered, or the engine did not take it. Then the Session goes back to the one that
   * answered before, and takes words again. Returns what is to be written on the record; null when nothing is.
   */
  async follow(record: OwnSessionRecord, owner: () => Promise<Principal | null>): Promise<Partial<OwnSessionRecord> | null> {
    let waits = pendingIn(record.modelChange);
    const { now, turns } = await this.read(record, async reader => ({ now: await store(reader).modelNow(record.sessionId), turns: waits ? await store(reader).turnsSince(record.sessionId, waits.at) : [] }));
    if (!now) return null;
    if (askedIn(record)) return this.putAsked(record, askedIn(record)!, now, owner);
    if (!waits && now.begun && same(now, record)) return null;
    const name = await this.names(record), standing = this.standing(record, now, name);
    if (waits) {
      if (turns.some(turn => turn.state === "completed")) return { modelChange: null };
      // The one before was still at work when it was changed again, and has answered since.
      waits = { ...waits, from: standing };
      const refused = await this.refusal(record, waits, now, turns[0]);
      if (refused === "answered") return { modelChange: null };
      if (refused) return this.goBack(record, waits, now, turns[0], refused, owner);
    }
    // A Turn that ran when it was changed failed only then, for the sake of the model it was asked with: nothing is left to wait for.
    if (!now.begun) await this.openGateSince(record, owner, now.since);
    if (same(now, record)) return waits && !same(waits.from, record.modelChange!.from) ? { modelChange: waits } : null;
    // Changed by another way than this Session's own menu.
    const from = standing, to = { model: now.model, name: name(now.model), effort: now.effort };
    return { model: to.model, modelName: to.name, effort: to.effort, modelChange: same(from, to) ? null : { from, to, at: now.since, refused: null } };
  }
  /** What was asked for too early, on the Session as soon as it takes it; until then nothing is written. */
  private async putAsked(record: OwnSessionRecord, asked: OwnSessionModelChange, now: OwnSessionModelNow, owner: () => Promise<Principal | null>): Promise<Partial<OwnSessionRecord> | null> {
    const { from } = asked;
    let to = asked.to;
    if (!same(now, to)) {
      const principal = await owner();
      if (!principal) return null;
      // Kept before the Session had a level of its own, which cannot be taken back to none.
      const effort = await this.standingEffort(record, to, now.effort);
      if (effort === undefined) return null;
      to = { ...to, effort };
      // Its owner chose another in the meantime: that is what counts, and the next look goes by it.
      try { if (!await this.put(principal, record, to.model, to.effort, "使用者在第一轮做完以前换的", now, asked)) return null; }
      catch (error) {
        if (!(error instanceof DomainError)) throw error;
        if (LATER.includes(error.code)) return null;
        const name = await this.names(record);
        return { model: now.model, modelName: name(now.model), effort: now.effort, modelChange: { ...asked, from: same(from, now) ? from : { model: now.model, name: name(now.model), effort: now.effort }, refused: { why: error.message, code: null } } };
      }
    }
    const { model, modelName, effort, modelChange } = await this.read(record, reader => this.after(record, { ...to, runtime: record.runtime }, reader));
    return { model, modelName, effort, modelChange };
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
        const effort = await this.standingEffort(record, from, to.effort);
        if (effort === undefined) return null;
        // Its owner chose another in the meantime: that is what counts, and the next look goes by it.
        if (!await this.revise(principal, record, from.model, effort, "引擎没有接受新模型，换回原来的", to)) return null;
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
    const gate = await this.closedGate(record);
    if (gate) await this.open(principal, record, gate);
  }
  /** The same with nobody pressing: only for a Turn that began before the change, and not again and again where it is refused. */
  private async openGateSince(record: OwnSessionRecord, owner: () => Promise<Principal | null>, since: string): Promise<void> {
    const gate = await this.closedGate(record, since), key = `${record.sessionId}:${gate?.version}`;
    if (!gate || Date.now() - (this.tried.get(key) ?? 0) < OPEN_AGAIN_MS) return;
    const principal = await owner();
    if (!principal) return;
    if (this.tried.size > 500) this.tried.clear();
    this.tried.set(key, Date.now());
    try { await this.open(principal, record, gate); this.deps.nudge(); }
    catch (error) { if (!(error instanceof DomainError)) throw error; }
  }
  private closedGate(record: OwnSessionRecord, before?: string) {
    return this.read(record, async reader => {
      const gate = await reader.recovery?.getRecoveryGate(record.sessionId);
      if (gate?.phase !== "blocked" || gate.causeKind !== "message" || !gate.causeId || gate.queueId || gate.claimId) return null;
      const turn = await reader.sessionMessages?.getSessionMessageProcessing(gate.causeId);
      if (turn?.state !== "failed" || turn.interruptOperationId || !OF_THE_MODEL[turn.failureCategory ?? ""] || before && turn.startedAt >= before) return null;
      return await reader.recovery?.getHoldOfSession(record.sessionId) ? null : gate;
    });
  }
  private async open(principal: Principal, record: OwnSessionRecord, gate: SessionRecoveryGate): Promise<void> {
    // Refused: somebody else decided first, or it is at work again.
    await this.deps.execute(principal, { type: "runtime.session.recovery.resume", projectId: record.projectId, operationId: this.deps.newId(), sessionId: record.sessionId,
      expectedVersion: gate.version, expectedCauseId: gate.causeId, resumeMessageId: gate.resumeMessageId, reason: "换了模型，接着做", evidenceRef: `own-session:${record.id}` });
  }
}
