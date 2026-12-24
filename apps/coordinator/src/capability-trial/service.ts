// Tries what a Role can really do on its engine before its work is given out (DEC-075, docs/architecture/session-runtime.md). The answer is
// checked by the system; "could not be tried just now" is kept apart from "cannot". A trial runs in no Session and wakes nobody.
import { randomUUID } from "node:crypto";
import { hasDecisionAuthority, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { browserSkill, capabilities, orderedCapabilities, type Capability, type CapabilityDispatch, type CapabilityKey, type CapabilityResult, type CapabilityStanding,
  type CapabilityTarget, type CapabilityTrial, type CapabilityVerdict, type CapabilityView, type CapabilityWayOut } from "@evoloop/contracts/capabilities";
import { capabilityName } from "@evoloop/contracts/capability-names";
import type { CapabilityTrialRequest } from "@evoloop/contracts/capability-requests";
import { sessionProvider, type CapabilityTrialTurnResult, type RuntimeProvider, type RuntimeSessionRecord, type RuntimeUsage } from "@evoloop/contracts/runtime";
import type { WorkflowService } from "@evoloop/core";
import * as store from "@evoloop/adapter-postgres/capability-trials";
import { writePaper, type QuestionPaper } from "./questions.js";

/** What the Role's Sessions are set up with, as far as it decides what they can do. */
export interface CapabilitySetup { hash: string; browserSkill: boolean; askInTurn: boolean }
/** An empty directory with the Role's skills in it, for one round of questions. */
export interface TrialPlace { cwd: string; /** `signal`: give up at once and leave no process behind. */ ask(prompt: string, questionReply: string | null, signal: AbortSignal): Promise<CapabilityTrialTurnResult | null>; remove(): Promise<void> }

/** How a trial came out, before it is saved. */
interface End { results: CapabilityResult[]; rounds: number; usage: RuntimeUsage | null; at: string }
interface Resolved { target: CapabilityTarget; setup: CapabilitySetup; cwd: string | null }

export interface CapabilityTrialDeps {
  pool: Parameters<typeof store.getCapabilityTrial>[0];
  service: Pick<WorkflowService, "getProject" | "getRole" | "getTask" | "listRuntimeSessions" | "listRoleRuntimeRevisions" | "getRoleSettings" | "runtimeProviderSettings">;
  /** Null: this service does not drive the engine, or the engine cannot be tried. */
  engineVersion(provider: RuntimeProvider): Promise<string | null>;
  instanceVersion(): Promise<string>;
  setup(projectId: string, roleId: string, provider: RuntimeProvider, cwd: string | null): Promise<CapabilitySetup>;
  /** `cwd`: where the Sessions work, to find the project's own skills; nothing else of it is used. */
  place(projectId: string, target: CapabilityTarget, cwd: string | null): Promise<TrialPlace>;
  /** This service holds the instance: a trial that is open as running and is not its own was left behind. */
  canWrite(): boolean;
  /** Null when a trial may begin now, else what stands in the way, in words. */
  standsInTheWay(): Promise<string | null>;
  projects(): Promise<string[]>;
  /** Tells the project's Leader; the same id is one message. False: nobody could be told now. */
  tellLeader?(projectId: string, about: string, words: string): Promise<boolean>;
  now(): string;
  onError?(error: unknown): void;
}

const unsureWords: Record<string, string> = {
  quota_exhausted: "引擎的额度用完了", authentication_failed: "引擎的登录失效了", rate_limited: "引擎正在限流", provider_unavailable: "模型服务这会儿用不上",
  connection_lost: "和引擎的连接断了", unsupported_model: "引擎不认这个模型",
};
const orAsk = "要问人，照旧可以从命令行提决定请求";
export const offhand = (capability: Capability, setup: CapabilitySetup, provider: RuntimeProvider): { code: string; reason: string } | null =>
  capability === "open-pages" && !setup.browserSkill ? { code: "NO_BROWSER_SKILL", reason: `职责没有配 ${browserSkill} 这个 skill，会话里没有浏览器` }
  : capability !== "ask-in-turn" || setup.askInTurn ? null
  // Only Codex has a switch for it (nativeUserInput); a Claude Session never has a question of its own.
  : provider === "codex" ? { code: "ASK_IN_TURN_OFF", reason: `引擎自己的提问没有给这个职责打开。${orAsk}` } : { code: "NO_ASK_IN_TURN", reason: `这个引擎在会话里没有自己的提问，也没有开关可开。${orAsk}` };
const added = (a: RuntimeUsage | null, b: RuntimeUsage | null): RuntimeUsage | null => {
  if (!a || !b) return a ?? b;
  const sum = (x?: number | null, y?: number | null) => x == null && y == null ? null : (x ?? 0) + (y ?? 0);
  return { inputTokens: sum(a.inputTokens, b.inputTokens), outputTokens: sum(a.outputTokens, b.outputTokens),
    cacheReadInputTokens: sum(a.cacheReadInputTokens, b.cacheReadInputTokens), cacheCreationInputTokens: sum(a.cacheCreationInputTokens, b.cacheCreationInputTokens) };
};
/** After the first, the second and every later time something could not be tried: from the third on once a day. */
const retryMinutes = [10, 30, 24 * 60];
const failuresBeforeTelling = 3;
/** How long an engine's version may be unreadable before the work that waits for it steps aside and the Leader hears of it. */
const unreadableMinutes = 10;
/** The other half of what `countsUntil` is for; it cannot be seen here, so it is said wherever a "has" is. */
const standInNote = "“有”也可能是网关换上的替身模型试出来的，这里看不出；活会照派，换回来做不成时按平常的失败处理";
class EngineUnreadable extends DomainError { constructor(readonly provider: RuntimeProvider) { super("CAPABILITY_UNAVAILABLE", `这个服务没有在用 ${provider}，或者读不到它的版本，试不了`); } }
/** Read off the setup, not answered by an engine: these stay true until the setup changes, and with it the key. */
const certain = new Set(["NO_BROWSER_SKILL", "ASK_IN_TURN_OFF", "NO_ASK_IN_TURN"]);
/** How long an engine's "lacks" counts: at first, after it was found again by itself, and from the third time in a row on. */
const lackingHours = [1, 3, 24];
type Settled = NonNullable<CapabilityStanding["result"]>;
const same = (a: CapabilityKey, b: CapabilityKey) => a.roleId === b.roleId && a.provider === b.provider && a.engineVersion === b.engineVersion &&
  a.instanceVersion === b.instanceVersion && a.model === b.model && a.setupHash === b.setupHash;
const usableModel = (session: RuntimeSessionRecord): string | null => session.executionProfile?.activeModel ?? session.model;

export class CapabilityTrialService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  private again = false;
  /** The trial this service is doing right now; one that is open as running and is not this one was left behind. */
  private running: string | null = null;
  /** Ends that could not be saved: written by the next round, so the quota they cost is not lost with them. */
  private readonly unsaved = new Map<string, End>();
  private readonly halt = new AbortController();
  private readonly startedAt: string;
  private readonly told = new Set<string>();
  /** Engines whose version could not be read when work asked for them: since when, and when it was last found so. */
  private readonly unreadable = new Map<RuntimeProvider, { since: string; seen: string }>();
  constructor(private readonly deps: CapabilityTrialDeps, private readonly pollMs = 15_000) { this.startedAt = deps.now(); }

  start(): void { if (this.timer || this.halt.signal.aborted) return; this.timer = setInterval(() => { void this.tick(); }, this.pollMs); this.timer.unref(); void this.tick(); }
  /** Ends the trial under way with its process and records it as "could not be tried". Whoever stops the service gives up the lease after this. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.halt.abort();
    // Bounded: a database that does not answer must not hold up the stop. The engine's own close still waits for its processes.
    let late: NodeJS.Timeout | undefined;
    await Promise.race([this.busy, new Promise<void>(done => { late = setTimeout(done, 15_000); })]);
    clearTimeout(late);
  }
  tick(): Promise<void> {
    if (this.halt.signal.aborted) return this.busy ?? Promise.resolve();
    if (this.busy) { this.again = true; return this.busy; }
    this.busy = (async () => { do { this.again = false; await this.round(); } while (this.again); })()
      .catch(error => this.deps.onError?.(error)).finally(() => { this.busy = null; });
    return this.busy;
  }

  /** What a trial for this Role or Session would be about: its engine, versions, model and setup as they are now. */
  private async resolve(principal: Principal, projectId: string, of: { roleId?: string | undefined; sessionId?: string | undefined }): Promise<Resolved> {
    const sessions = await this.deps.service.listRuntimeSessions(principal, projectId);
    if (of.sessionId) {
      const session = sessions.find(item => item.id === of.sessionId);
      if (!session) throw new DomainError("NOT_FOUND", "没有这个会话");
      return this.targetOf(projectId, session.roleId, sessionProvider(session), usableModel(session), session.cwd, session.id);
    }
    const roleId = of.roleId!;
    await this.deps.service.getRole(principal, projectId, roleId);
    const [history, settings] = await Promise.all([this.deps.service.listRoleRuntimeRevisions(principal, projectId, roleId), this.deps.service.getRoleSettings(principal, projectId)]);
    const wanted = settings.items.find(item => item.roleId === roleId)?.spec?.runtime;
    const provider = history.at(-1)?.provider ?? wanted?.provider ?? this.deps.service.runtimeProviderSettings().defaultProvider;
    // The Role as it works now: its newest open Session, else what its settings name first.
    const session = sessions.filter(item => item.roleId === roleId && item.state !== "closed" && sessionProvider(item) === provider)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    return this.targetOf(projectId, roleId, provider, session ? usableModel(session) : wanted?.models?.[0] ?? null, session?.cwd ?? null, null);
  }
  private async targetOf(projectId: string, roleId: string, provider: RuntimeProvider, model: string | null, cwd: string | null, sessionId: string | null): Promise<Resolved> {
    // Old Sessions may name something that is no Role of the project; there is nobody to try then.
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(roleId)) throw new DomainError("CAPABILITY_UNAVAILABLE", "这个会话不属于任何职责，试不了");
    roleId = roleId.toLowerCase();
    const [engineVersion, instanceVersion, setup] = await Promise.all([this.deps.engineVersion(provider).catch(() => null), this.deps.instanceVersion(), this.deps.setup(projectId, roleId, provider, cwd)]);
    if (!engineVersion) throw new EngineUnreadable(provider);
    this.unreadable.delete(provider);
    return { target: { roleId, sessionId, provider, engineVersion, instanceVersion, model, setupHash: setup.hash }, setup, cwd };
  }

  /** Each capability of the list for this Role or Session: has, lacks, never tried, being tried, or could not be tried; and what the work needs. */
  async view(principal: Principal, projectId: string, of: { roleId?: string | undefined; sessionId?: string | undefined; taskId?: string | undefined }): Promise<CapabilityView> {
    await this.deps.service.getProject(principal, projectId);
    if (of.taskId) await this.deps.service.getTask(principal, projectId, of.taskId);
    if (!of.roleId && !of.sessionId) {
      const recipient = await store.capabilityRecipient(this.deps.pool, projectId, { taskId: of.taskId! });
      if (!recipient) throw new DomainError("CAPABILITY_UNAVAILABLE", "这项任务现在不在任何受管会话手里，它的职责也没有会话，试不了");
      of = { taskId: of.taskId, ...(recipient.sessionId ? { sessionId: recipient.sessionId } : { roleId: recipient.roleId }) };
    }
    const { target } = await this.resolve(principal, projectId, of);
    const needs = await store.readCapabilityNeeds(this.deps.pool, projectId, target.roleId, of.taskId ?? null);
    const [items, trial] = await this.standings(projectId, target, needs);
    const needed = items.filter(item => item.neededBy.length), missing = needed.filter(item => item.state === "lacks").map(item => item.capability);
    const others = missing.length ? await this.others(principal, projectId, target, needed.map(item => item.capability)) : [];
    const open = needed.filter(item => item.state !== "has" && item.state !== "lacks").map(item => item.capability);
    const retry = open.length && !trial ? await this.retryOf(projectId, target, open) : null;
    return { projectId, target, taskId: of.taskId ?? null, items, missing, open, retry: retry && { failures: retry.failures, at: retry.at }, trial: trial && await this.shown(trial), waysOut: missing.length ? waysOut(items.filter(item => missing.includes(item.capability)), others.length) : [], others, note: standInNote };
  }
  private async standings(projectId: string, target: CapabilityTarget, needs: { role: Capability[]; task: Capability[] }): Promise<[CapabilityStanding[], CapabilityTrial | null]> {
    const [latest, trial] = await Promise.all([this.latest(projectId, target), store.openCapabilityTrial(this.deps.pool, projectId, target)]);
    const cut = trial && this.leftBehind(trial) ? this.endOf(trial) : null;
    return [capabilities.map(capability => {
      const ended = cut?.results.find(item => item.capability === capability), known = latest.find(item => item.capability === capability) ?? null;
      const result = ended && (ended.outcome !== "unsure" || !known) ? { ...ended, trialId: trial!.id, countsUntil: null } : known;
      const trying = !cut && (trial?.capabilities.includes(capability) ?? false);
      return { capability, name: capabilityName[capability], neededBy: [...(needs.role.includes(capability) ? ["role" as const] : []), ...(needs.task.includes(capability) ? ["task" as const] : [])],
        state: trying ? "trying" as const : !result || this.expired(result) ? "untried" as const : result.outcome, result };
    }), trial];
  }
  /**
   * The answers that stand, and how long. A gateway in front of an engine may answer with another model when a quota is spent, without saying so:
   * the engine names the model that was asked for, and only the gateway's own records know better. So no engine's "lacks" is final here,
   * whether or not there is a gateway, which cannot be told reliably either.
   */
  private async latest(projectId: string, target: CapabilityTarget): Promise<Settled[]> {
    const latest = await store.latestCapabilityResults(this.deps.pool, projectId, target);
    const doubtful = latest.filter(item => item.outcome === "lacks" && !certain.has(item.code));
    const again = doubtful.length ? await store.lackingInARow(this.deps.pool, projectId, target, doubtful.map(item => item.capability)) : null;
    return latest.map(item => ({ ...item, countsUntil: doubtful.includes(item)
      ? new Date(Date.parse(item.at) + lackingHours[Math.min(Math.max(again!.get(item.capability) ?? 0, 1), lackingHours.length) - 1]! * 3_600_000).toISOString() : null }));
  }
  private expired(result: Settled): boolean { return result.countsUntil !== null && result.countsUntil <= this.deps.now(); }
  /** Open Sessions of the project whose own results already cover everything needed here. */
  private async others(principal: Principal, projectId: string, target: CapabilityTarget, needed: readonly Capability[]): Promise<CapabilityView["others"]> {
    const sessions = (await this.deps.service.listRuntimeSessions(principal, projectId)).filter(item => item.state === "ready" && item.id !== target.sessionId).slice(0, 50);
    const found: CapabilityView["others"] = [];
    for (const session of sessions) {
      const own = await this.targetOf(projectId, session.roleId, sessionProvider(session), usableModel(session), session.cwd, session.id).catch(() => null);
      if (!own) continue;
      const has = new Set((await store.latestCapabilityResults(this.deps.pool, projectId, own.target)).filter(item => item.outcome === "has").map(item => item.capability));
      if (needed.every(item => has.has(item))) found.push({ sessionId: session.id, roleId: session.roleId });
    }
    return found;
  }

  /**
   * The check before work is given out. Null: nothing is needed, or it goes to nobody this service can try. `turn`: the work's turn has come, so
   * what is not settled is tried now (or when it is due again) without anybody asking.
   */
  async verdict(projectId: string, what: CapabilityDispatch, actorId: string, turn = "queueEntryId" in what): Promise<CapabilityVerdict | null> {
    const recipient = await store.capabilityRecipient(this.deps.pool, projectId, what);
    if (!recipient) return null;
    const { taskId } = recipient, needs = await store.readCapabilityNeeds(this.deps.pool, projectId, recipient.roleId, taskId);
    if (!needs.role.length && !needs.task.length) return null;
    const reader = this.reader(projectId), of = recipient.sessionId ? { sessionId: recipient.sessionId } : { roleId: recipient.roleId };
    let target: CapabilityTarget;
    try { ({ target } = await this.resolve(reader, projectId, of)); }
    catch (error) {
      if (!(error instanceof DomainError)) throw error;
      const stuck = turn && error instanceof EngineUnreadable && await this.unreadableFor(projectId, error);
      return { state: "open", later: true, stuck, words: `不知道有没有这份活要的能力：${error.message}` };
    }
    const [items, trial] = await this.standings(projectId, target, needs), needed = items.filter(item => item.neededBy.length);
    // A trial under way may be somebody trying again what was found missing; the answer until then is the last one.
    const latest = await this.latest(projectId, target), past = latest.filter(item => this.expired(item)).map(item => item.capability);
    const settled = new Map(latest.filter(item => !past.includes(item.capability)).map(item => [item.capability, item]));
    const lacking = needed.filter(item => settled.get(item.capability)?.outcome === "lacks").map(item => ({ ...item, result: settled.get(item.capability)! }));
    if (lacking.length) {
      const others = await this.others(reader, projectId, target, needed.map(item => item.capability));
      const until = lacking.flatMap(item => item.result.countsUntil ?? []).sort()[0];
      return { state: "lacks", words: `缺能力，不派：${lacking.map(item => `${item.name}（${item.result.reason}）`).join("；")}。四条路选一条：${
        waysOut(lacking, others.length).map((way, i) => `${i + 1} ${way.words}`).join("。")}。${others.length ? `做得了的会话：${others.slice(0, 5).map(item => item.sessionId).join("、")}。` : ""
      }${until ? `也可能是网关临时换了模型，这个“没有”只算到${beijing(until)}，过后自动再试。` : ""}${standInNote}。觉得判错了，可以再试一次：${command(projectId, of, taskId)}` };
    }
    const open = needed.filter(item => settled.get(item.capability)?.outcome !== "has").map(item => item.capability);
    if (!open.length) return { state: "ready" };
    const names = open.map(item => capabilityName[item]).join("、"), retry = await this.retryOf(projectId, target, open);
    // One that no longer counts is tried again whoever asks; what was never tried only when its turn has come.
    const stale = open.filter(item => past.includes(item));
    if ((turn || stale.length) && !trial && (!retry || retry.due)) {
      await store.requestCapabilityTrial(this.deps.pool, projectId, { id: randomUUID(), target, capabilities: orderedCapabilities(open), source: "dispatch", requestedBy: actorId, requestedAt: this.deps.now() });
      void this.tick();
    }
    if (turn && retry && retry.failures >= failuresBeforeTelling) await this.tell(projectId, target, retry.last);
    return { state: "open", later: !!retry, stuck: !!retry && !retry.due && !trial, words: retry ? `${names}暂时试不了：${retry.reason}。${beijing(retry.at)} 左右会再试；要现在试：${command(projectId, of, taskId)}`
      : stale.length ? `上次试出没有${stale.map(item => capabilityName[item]).join("、")}，已经过了一阵，不再算数，正在再试；试完再派一次，或者排进会话的队伍`
      : `${names}还没试过，不能直接派。先试一次，有了再派：${command(projectId, of, taskId)}；或者排进会话的队伍，轮到时会自己试` };
  }
  /** Nothing when it was never tried. Due at once when the engine works again, or this service started, since the last time. */
  private async retryOf(projectId: string, target: CapabilityTarget, open: Capability[]): Promise<{ failures: number; at: string; due: boolean; reason: string; last: CapabilityTrial } | null> {
    const trials = await store.unsettledCapabilityTrials(this.deps.pool, projectId, target, open), last = trials[0];
    if (!last) return null;
    const { code, reason } = last.results.find(item => item.outcome === "unsure") ?? { code: "NO_OUTCOME", reason: "没有结果" };
    const again = last.finishedAt! < this.startedAt || (code === "QUOTA_EXHAUSTED" || code === "AUTHENTICATION_FAILED") &&
      await store.engineWorkedSince(this.deps.pool, last, code, trials.length >= retryMinutes.length ? trials[1]! : null);
    const now = this.deps.now(), at = again ? now : new Date(Date.parse(last.finishedAt!) + retryMinutes[Math.min(trials.length, retryMinutes.length) - 1]! * 60_000).toISOString();
    return { failures: trials.length, at, due: at <= now, reason, last };
  }
  /** One message for one obstacle, however many Tasks and Roles it stands in the way of. */
  private async tell(projectId: string, target: CapabilityTarget, last: CapabilityTrial): Promise<void> {
    const unsure = last.results.find(item => item.outcome === "unsure");
    const since = unsure && await store.obstacleSince(this.deps.pool, projectId, target.provider, unsure.code);
    if (since) await this.sayOnce(projectId, `${since}:${unsure.code}`, `【能力暂时试不了】${target.provider} 连着 ${failuresBeforeTelling} 次没试成：${unsure.reason}。要先试能力的任务等着，后面不用试的照常做。` +
      "之后一天自动再试一次；引擎因为额度或登录的暂停一放行，也会马上再试。已经修好、不想等，就手动再试。同一个原因只说这一次。");
  }
  private async sayOnce(projectId: string, about: string, words: string): Promise<void> {
    if (!this.told.has(`${projectId}:${about}`) && await this.deps.tellLeader?.(projectId, about, words)) this.told.add(`${projectId}:${about}`);
  }
  /** Work waits for an engine whose version cannot be read, so nothing can be tried or counted. Has it been so for a while? Then it is said, once. */
  private async unreadableFor(projectId: string, { provider }: EngineUnreadable): Promise<boolean> {
    const now = this.deps.now(), known = this.unreadable.get(provider), minutes = (from: string) => (Date.parse(now) - Date.parse(from)) / 60_000;
    // Nobody asked for a while: whether it worked in between is not known, so it begins anew.
    const since = known && minutes(known.seen) < unreadableMinutes ? known.since : now;
    this.unreadable.set(provider, { since, seen: now });
    if (minutes(since) < unreadableMinutes) return false;
    await this.sayOnce(projectId, `engine-version:${provider}:${since}`, `【能力暂时试不了】${provider} 的版本已经 ${unreadableMinutes} 分钟读不到，要先试能力的任务等着，后面不用试的照常做。` +
      "看一下这个引擎还在不在用、连没连上；读到以后会自己试，不用逐件处理。");
    return true;
  }

  /** Asks for a trial and answers at once; it runs when nothing stands in the way. Trying again by hand is always possible and adds to the history. */
  async request(principal: Principal, projectId: string, input: CapabilityTrialRequest): Promise<CapabilityTrial> {
    await this.deps.service.getProject(principal, projectId);
    if (!hasDecisionAuthority(principal, projectId, "management")) throw new DomainError("FORBIDDEN", "试能力要花额度，需要项目管理权限");
    const known = await store.getCapabilityTrial(this.deps.pool, projectId, input.operationId);
    if (known) return this.one(known);
    if (input.taskId) await this.deps.service.getTask(principal, projectId, input.taskId);
    const { target } = await this.resolve(principal, projectId, input);
    const needs = await store.readCapabilityNeeds(this.deps.pool, projectId, target.roleId, input.taskId ?? null);
    const wanted = orderedCapabilities(input.capabilities ?? [...needs.role, ...needs.task]);
    if (!wanted.length) throw new DomainError("NOTHING_NEEDED", "职责和任务都没有写要什么能力；写上 needs，或者指明要试哪几样");
    // One left behind must not answer for this request.
    if (this.deps.canWrite()) await this.closeLeftBehind();
    await store.requestCapabilityTrial(this.deps.pool, projectId, { id: input.operationId, target, capabilities: wanted, source: "manual", requestedBy: principal.actorId, requestedAt: this.deps.now() });
    // Not saved: another request for the same thing is still open. It answers for this one when it covers it.
    const saved = await store.getCapabilityTrial(this.deps.pool, projectId, input.operationId) ?? await store.openCapabilityTrial(this.deps.pool, projectId, target);
    if (!saved) throw new DomainError("TRIAL_JUST_FINISHED", "同一项刚试完，看一眼结果；还要试就再发一次");
    if (saved.id !== input.operationId && !wanted.every(item => saved.capabilities.includes(item)))
      throw new DomainError("TRIAL_IN_PROGRESS", `同一个职责正在试 ${saved.capabilities.map(item => capabilityName[item]).join("、")}（${saved.id}）；等它完了再试别的`);
    void this.tick();
    return this.one(saved);
  }
  async get(principal: Principal, projectId: string, trialId: string): Promise<CapabilityTrial> {
    await this.deps.service.getProject(principal, projectId);
    const trial = await store.getCapabilityTrial(this.deps.pool, projectId, trialId);
    if (!trial) throw new DomainError("NOT_FOUND", "没有这次试");
    return this.one(trial);
  }
  private async one(trial: CapabilityTrial): Promise<CapabilityTrial> {
    const shown = await this.shown(trial);
    return shown.results.some(item => item.outcome === "has") ? { ...shown, note: standInNote } : shown;
  }
  async list(principal: Principal, projectId: string, roleId: string | null, limit: number): Promise<CapabilityTrial[]> {
    await this.deps.service.getProject(principal, projectId);
    return Promise.all((await store.listCapabilityTrials(this.deps.pool, projectId, roleId, limit)).map(trial => this.shown(trial)));
  }
  private async shown(trial: CapabilityTrial): Promise<CapabilityTrial> {
    if (this.leftBehind(trial)) { const { at, ...end } = this.endOf(trial); return { ...trial, ...end, state: "finished", finishedAt: at }; }
    return trial.state !== "waiting" ? trial : { ...trial, waitingFor: await this.deps.standsInTheWay()
      ?? (await store.providerHeld(this.deps.pool, trial.projectId, trial.provider) ? "引擎因为额度或登录暂停着，恢复后就试" 
        : await store.capabilityTrialsAhead(this.deps.pool, trial.id) ? "前面还有别的在试" : "马上就试") };
  }

  /** Open as running, and nobody is doing it: the service was stopped in the middle, or its end could not be saved. */
  private leftBehind(trial: CapabilityTrial): boolean { return trial.state === "running" && trial.id !== this.running; }
  /** How one that was left behind ended: as it really came out when that is still known here, else as "could not be tried". */
  private endOf(trial: CapabilityTrial): End {
    return this.unsaved.get(trial.id) ?? this.unsure(trial, "SERVICE_RESTARTED", "试到一半服务重启了", trial.rounds, trial.usage);
  }
  private unsure(trial: CapabilityTrial, code: string, reason: string, rounds: number, usage: RuntimeUsage | null): End {
    const at = this.deps.now();
    return { results: trial.capabilities.map(capability => ({ capability, outcome: "unsure", code, reason, at })), rounds, usage, at };
  }
  /** At the start of every round, paused or not: it starts nothing, and while one stays open as running no other trial can begin. */
  private async closeLeftBehind(): Promise<void> {
    const open = await store.abandonedCapabilityTrials(this.deps.pool);
    for (const id of this.unsaved.keys()) if (!open.some(trial => trial.id === id)) this.unsaved.delete(id);
    for (const trial of open) if (this.leftBehind(trial)) {
      await store.finishCapabilityTrial(this.deps.pool, trial.projectId, trial.id, this.endOf(trial));
      this.unsaved.delete(trial.id);
    }
  }

  private async round(): Promise<void> {
    if (this.deps.canWrite()) await this.closeLeftBehind();
    if (this.halt.signal.aborted || await this.deps.standsInTheWay()) return;
    for (const projectId of new Set(await this.deps.projects())) for (const trial of await store.waitingCapabilityTrials(this.deps.pool, projectId)) {
      if (this.halt.signal.aborted || await this.deps.standsInTheWay()) return;
      if (await store.providerHeld(this.deps.pool, projectId, trial.provider)) continue;
      this.running = trial.id;
      try {
        if (!await store.startCapabilityTrial(this.deps.pool, projectId, trial.id, this.deps.now())) continue;
        const end = await this.run(trial).catch(error => {
          this.deps.onError?.(error);
          return this.unsure(trial, "TRIAL_BROKE", "试的过程自己出了错，和这项能力无关", 0, null);
        });
        this.unsaved.set(trial.id, end);
        await store.finishCapabilityTrial(this.deps.pool, projectId, trial.id, end);
        this.unsaved.delete(trial.id);
      } finally { this.running = null; }
    }
  }

  private async run(trial: CapabilityTrial): Promise<End> {
    const results = new Map<Capability, Omit<CapabilityResult, "at">>();
    const settle = (capability: Capability, outcome: CapabilityResult["outcome"], code: string, reason: string) => results.set(capability, { capability, outcome, code, reason });
    const now = await this.current(trial);
    let rounds = 0, usage: RuntimeUsage | null = null;
    let left = trial.capabilities;
    if (!now || !same(now.target, trial)) {
      for (const capability of left) settle(capability, "unsure", "OUTDATED", "等着试的时候，引擎、版本、模型或职责的设置换了；要的话按现在的再试一次");
      left = [];
    } else for (const capability of left) {
      const known = offhand(capability, now.setup, trial.provider);
      if (known) settle(capability, "lacks", known.code, known.reason);
    }
    left = left.filter(item => !results.has(item));
    // One wrong answer may be a slip: a second, new question decides. Only two wrong answers make a "cannot".
    const wrong = new Set<Capability>();
    while (left.length && rounds < 2) {
      const { turn, judged } = await this.askOnce(trial, now!.cwd, left);
      rounds++;
      usage = added(usage, turn?.usage ?? null);
      if (this.halt.signal.aborted) { for (const capability of left) settle(capability, "unsure", "SERVICE_STOPPED", "试到一半服务停了"); break; }
      if (turn?.outcome !== "answered") {
        const [code, reason] = !turn ? ["RUNTIME_UNAVAILABLE", "这个服务没有在用这个引擎"]
          : turn.outcome === "refused" ? [turn.failure.category.toUpperCase(), unsureWords[turn.failure.category] ?? `引擎没有接：${turn.failure.summary.slice(0, 200)}`]
          : ["NO_OUTCOME", `这一轮没有正常结束：${turn.detail.slice(0, 200)}`];
        for (const capability of left) settle(capability, "unsure", code!, reason!);
        break;
      }
      for (const [capability, answer] of judged!)
        if (answer.passed) settle(capability, "has", "PASSED", wrong.has(capability) ? "第一次没做对，换一题做对了" : "当场做对了");
        else if (answer.passed === null) settle(capability, "unsure", answer.code, answer.reason);
        else if (wrong.has(capability)) settle(capability, "lacks", answer.code, `换了一题，两次都没做成：${answer.reason}`);
        else { wrong.add(capability); settle(capability, "unsure", "ONE_ANSWER", `只判成了一题，还不能下结论：${answer.reason}`); }
      left = left.filter(item => results.get(item)!.outcome !== "has");
    }
    const at = this.deps.now();
    return { results: trial.capabilities.map(capability => ({ ...results.get(capability)!, at })), rounds, usage, at };
  }
  private async askOnce(trial: CapabilityTrial, cwd: string | null, wanted: Capability[]): Promise<{ turn: CapabilityTrialTurnResult | null; judged?: Awaited<ReturnType<QuestionPaper["judge"]>> }> {
    const place = await this.deps.place(trial.projectId, trial, cwd);
    try {
      const paper = await writePaper(place.cwd, wanted, { signal: this.halt.signal });
      try {
        const turn = await place.ask(paper.prompt, paper.questionReply, this.halt.signal);
        return turn?.outcome === "answered" ? { turn, judged: await paper.judge(turn.text, turn.asked) } : { turn };
      } finally { await paper.close(); }
    } finally { await place.remove(); }
  }
  /** The same Role or Session as it is now; null when it is gone. */
  private async current(trial: CapabilityTrial): Promise<Resolved | null> {
    try { return await this.resolve(this.reader(trial.projectId), trial.projectId, trial.sessionId ? { sessionId: trial.sessionId } : { roleId: trial.roleId }); }
    catch (error) { if (error instanceof DomainError) return null; throw error; }
  }
  private reader(projectId: string): Principal { return { actorId: "system:capability-trial", projectIds: [projectId], permissions: [], identityKind: "agent" }; }
}

/** With the date: some of these are a day away. */
const beijing = (iso: string): string => `北京时间 ${new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short" }).format(new Date(iso)).slice(5)}`;
const command = (projectId: string, of: { sessionId: string } | { roleId: string }, taskId: string): string =>
  `evoloop capability try --project ${projectId} ${"sessionId" in of ? `--session ${of.sessionId}` : `--role ${of.roleId}`} --task ${taskId} --until-done`;

const list = (items: readonly CapabilityStanding[]) => items.map(item => item.name).join("、");
export function waysOut(missing: CapabilityStanding[], others: number): CapabilityWayOut[] {
  const browser = missing.find(item => item.result?.code === "NO_BROWSER_SKILL"), asking = missing.find(item => item.result?.code === "ASK_IN_TURN_OFF");
  // Nothing can be added to an engine that has no question of its own: only another engine helps.
  const never = missing.find(item => item.result?.code === "NO_ASK_IN_TURN"), rest = missing.filter(item => item !== browser && item !== asking && item !== never);
  return [
    ...(browser || asking || rest.length ? [{ way: "add" as const, words: [browser && `给职责加上 ${browserSkill} 这个 skill，就能打开本机页面`, asking && "在引擎配置里给这个职责打开当场提问",
      rest.length && `把缺的补上（换模型、装上工具），再试一次：${list(rest)}`].filter(Boolean).join("；") }] : []),
    { way: "change-engine", words: `换一个有${list(missing)}的引擎或模型来做${never ? "；当场提问只有 Codex 有，换过去以后还要在引擎配置里给这个职责打开" : ""}` },
    { way: "change-person", words: others ? `交给已经试过、样样都有的会话（${others} 个）` : "换一个做得了的会话；现在还没有试过、样样都有的" },
    { way: "stop", words: "先不派，把任务改成不需要这些，或者停下来" },
  ];
}
