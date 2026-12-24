// Tries what a Role can really do on its engine before its work is given out (DEC-075, docs/architecture/session-runtime.md). The answer is
// checked by the system; "could not be tried just now" is kept apart from "cannot". A trial runs in no Session and wakes nobody.
import { hasDecisionAuthority, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { browserSkill, capabilities, orderedCapabilities, type Capability, type CapabilityKey, type CapabilityResult, type CapabilityStanding,
  type CapabilityTarget, type CapabilityTrial, type CapabilityView, type CapabilityWayOut } from "@evoloop/contracts/capabilities";
import { capabilityName } from "@evoloop/contracts/capability-names";
import type { CapabilityTrialRequest } from "@evoloop/contracts/capability-requests";
import { sessionProvider, type CapabilityTrialTurnResult, type RuntimeProvider, type RuntimeSessionRecord, type RuntimeUsage } from "@evoloop/contracts/runtime";
import type { WorkflowService } from "@evoloop/core";
import * as store from "@evoloop/adapter-postgres/capability-trials";
import { writePaper, type QuestionPaper } from "./questions.js";

/** What the Role's Sessions are set up with, as far as it decides what they can do. */
export interface CapabilitySetup { hash: string; browserSkill: boolean; askInTurn: boolean }
/** An empty directory with the Role's skills in it, for one round of questions. */
export interface TrialPlace { cwd: string; ask(prompt: string, questionReply: string | null): Promise<CapabilityTrialTurnResult | null>; remove(): Promise<void> }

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
  /** Null when a trial may begin now, else what stands in the way, in words. */
  standsInTheWay(): Promise<string | null>;
  projects(): Promise<string[]>;
  now(): string;
  onError?(error: unknown): void;
}

const unsureWords: Record<string, string> = {
  quota_exhausted: "引擎的额度用完了", authentication_failed: "引擎的登录失效了", rate_limited: "引擎正在限流", provider_unavailable: "模型服务这会儿用不上",
  connection_lost: "和引擎的连接断了", unsupported_model: "引擎不认这个模型",
};
const offhand = (capability: Capability, setup: CapabilitySetup): { code: string; reason: string } | null =>
  capability === "open-pages" && !setup.browserSkill ? { code: "NO_BROWSER_SKILL", reason: `职责没有配 ${browserSkill} 这个 skill，会话里没有浏览器` }
  : capability === "ask-in-turn" && !setup.askInTurn ? { code: "ASK_IN_TURN_OFF", reason: "引擎自己的提问没有给这个职责打开。要问人，照旧可以从命令行提决定请求" } : null;
const added = (a: RuntimeUsage | null, b: RuntimeUsage | null): RuntimeUsage | null => {
  if (!a || !b) return a ?? b;
  const sum = (x?: number | null, y?: number | null) => x == null && y == null ? null : (x ?? 0) + (y ?? 0);
  return { inputTokens: sum(a.inputTokens, b.inputTokens), outputTokens: sum(a.outputTokens, b.outputTokens),
    cacheReadInputTokens: sum(a.cacheReadInputTokens, b.cacheReadInputTokens), cacheCreationInputTokens: sum(a.cacheCreationInputTokens, b.cacheCreationInputTokens) };
};
const same = (a: CapabilityKey, b: CapabilityKey) => a.roleId === b.roleId && a.provider === b.provider && a.engineVersion === b.engineVersion &&
  a.instanceVersion === b.instanceVersion && a.model === b.model && a.setupHash === b.setupHash;
const usableModel = (session: RuntimeSessionRecord): string | null => session.executionProfile?.activeModel ?? session.model;

export class CapabilityTrialService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  private again = false;
  private recovered = false;
  constructor(private readonly deps: CapabilityTrialDeps, private readonly pollMs = 15_000) {}

  start(): void { if (this.timer) return; this.timer = setInterval(() => { void this.tick(); }, this.pollMs); this.timer.unref(); void this.tick(); }
  /** A trial under way is not waited for: the next start of the service closes it as "could not be tried". */
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick(): Promise<void> {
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
    if (!engineVersion) throw new DomainError("CAPABILITY_UNAVAILABLE", `这个服务没有在用 ${provider}，或者读不到它的版本，试不了`);
    return { target: { roleId, sessionId, provider, engineVersion, instanceVersion, model, setupHash: setup.hash }, setup, cwd };
  }

  /** Each capability of the list for this Role or Session: has, lacks, never tried, being tried, or could not be tried; and what the work needs. */
  async view(principal: Principal, projectId: string, of: { roleId?: string | undefined; sessionId?: string | undefined; taskId?: string | undefined }): Promise<CapabilityView> {
    await this.deps.service.getProject(principal, projectId);
    if (of.taskId) await this.deps.service.getTask(principal, projectId, of.taskId);
    const { target } = await this.resolve(principal, projectId, of);
    const needs = await store.readCapabilityNeeds(this.deps.pool, projectId, target.roleId, of.taskId ?? null);
    const [items, trial] = await this.standings(projectId, target, needs);
    const needed = items.filter(item => item.neededBy.length), missing = needed.filter(item => item.state === "lacks").map(item => item.capability);
    const others = missing.length ? await this.others(principal, projectId, target, needed.map(item => item.capability)) : [];
    return { projectId, target, taskId: of.taskId ?? null, items, missing, open: needed.filter(item => item.state !== "has" && item.state !== "lacks").map(item => item.capability),
      trial: trial && await this.shown(trial), waysOut: missing.length ? waysOut(items.filter(item => missing.includes(item.capability)), others.length) : [], others };
  }
  private async standings(projectId: string, target: CapabilityTarget, needs: { role: Capability[]; task: Capability[] }): Promise<[CapabilityStanding[], CapabilityTrial | null]> {
    const [latest, trial] = await Promise.all([store.latestCapabilityResults(this.deps.pool, projectId, target), store.openCapabilityTrial(this.deps.pool, projectId, target)]);
    return [capabilities.map(capability => {
      const result = latest.find(item => item.capability === capability) ?? null;
      const trying = trial?.capabilities.includes(capability) ?? false;
      return { capability, name: capabilityName[capability], neededBy: [...(needs.role.includes(capability) ? ["role" as const] : []), ...(needs.task.includes(capability) ? ["task" as const] : [])],
        state: trying ? "trying" as const : result?.outcome ?? "untried" as const, result };
    }), trial];
  }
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

  /** Asks for a trial and answers at once; it runs when nothing stands in the way. Trying again by hand is always possible and adds to the history. */
  async request(principal: Principal, projectId: string, input: CapabilityTrialRequest): Promise<CapabilityTrial> {
    await this.deps.service.getProject(principal, projectId);
    if (!hasDecisionAuthority(principal, projectId, "management")) throw new DomainError("FORBIDDEN", "试能力要花额度，需要项目管理权限");
    const known = await store.getCapabilityTrial(this.deps.pool, projectId, input.operationId);
    if (known) return this.shown(known);
    if (input.taskId) await this.deps.service.getTask(principal, projectId, input.taskId);
    const { target } = await this.resolve(principal, projectId, input);
    const needs = await store.readCapabilityNeeds(this.deps.pool, projectId, target.roleId, input.taskId ?? null);
    const wanted = orderedCapabilities(input.capabilities ?? [...needs.role, ...needs.task]);
    if (!wanted.length) throw new DomainError("NOTHING_NEEDED", "职责和任务都没有写要什么能力；写上 needs，或者指明要试哪几样");
    await store.requestCapabilityTrial(this.deps.pool, projectId, { id: input.operationId, target, capabilities: wanted, source: "manual", requestedBy: principal.actorId, requestedAt: this.deps.now() });
    // Not saved: another request for the same thing is still open. It answers for this one when it covers it.
    const saved = await store.getCapabilityTrial(this.deps.pool, projectId, input.operationId) ?? await store.openCapabilityTrial(this.deps.pool, projectId, target);
    if (!saved) throw new DomainError("TRIAL_JUST_FINISHED", "同一项刚试完，看一眼结果；还要试就再发一次");
    if (saved.id !== input.operationId && !wanted.every(item => saved.capabilities.includes(item)))
      throw new DomainError("TRIAL_IN_PROGRESS", `同一个职责正在试 ${saved.capabilities.map(item => capabilityName[item]).join("、")}（${saved.id}）；等它完了再试别的`);
    void this.tick();
    return this.shown(saved);
  }
  async get(principal: Principal, projectId: string, trialId: string): Promise<CapabilityTrial> {
    await this.deps.service.getProject(principal, projectId);
    const trial = await store.getCapabilityTrial(this.deps.pool, projectId, trialId);
    if (!trial) throw new DomainError("NOT_FOUND", "没有这次试");
    return this.shown(trial);
  }
  async list(principal: Principal, projectId: string, roleId: string | null, limit: number): Promise<CapabilityTrial[]> {
    await this.deps.service.getProject(principal, projectId);
    return Promise.all((await store.listCapabilityTrials(this.deps.pool, projectId, roleId, limit)).map(trial => this.shown(trial)));
  }
  private async shown(trial: CapabilityTrial): Promise<CapabilityTrial> {
    return trial.state !== "waiting" ? trial : { ...trial, waitingFor: await this.deps.standsInTheWay()
      ?? (await store.providerHeld(this.deps.pool, trial.projectId, trial.provider) ? "引擎因为额度或登录暂停着，恢复后就试" 
        : await store.capabilityTrialsAhead(this.deps.pool, trial.id) ? "前面还有别的在试" : "马上就试") };
  }

  private async round(): Promise<void> {
    if (await this.deps.standsInTheWay()) return;
    if (!this.recovered) {
      for (const trial of await store.abandonedCapabilityTrials(this.deps.pool))
        await this.finish(trial, trial.capabilities.map(capability => ({ capability, outcome: "unsure", code: "SERVICE_RESTARTED", reason: "试到一半服务重启了" })), trial.rounds, trial.usage);
      this.recovered = true;
    }
    for (const projectId of new Set(await this.deps.projects())) for (const trial of await store.waitingCapabilityTrials(this.deps.pool, projectId)) {
      if (await this.deps.standsInTheWay()) return;
      if (await store.providerHeld(this.deps.pool, projectId, trial.provider)) continue;
      if (!await store.startCapabilityTrial(this.deps.pool, projectId, trial.id, this.deps.now())) continue;
      try { await this.run(trial); }
      catch (error) {
        this.deps.onError?.(error);
        await this.finish(trial, trial.capabilities.map(capability => ({ capability, outcome: "unsure", code: "TRIAL_BROKE", reason: "试的过程自己出了错，和这项能力无关" })), 0, null);
      }
    }
  }
  private async finish(trial: CapabilityTrial, results: Array<Omit<CapabilityResult, "at">>, rounds: number, usage: RuntimeUsage | null): Promise<void> {
    const at = this.deps.now();
    await store.finishCapabilityTrial(this.deps.pool, trial.projectId, trial.id, { results: results.map(result => ({ ...result, at })), rounds, usage, at });
  }

  private async run(trial: CapabilityTrial): Promise<void> {
    const results = new Map<Capability, Omit<CapabilityResult, "at">>();
    const settle = (capability: Capability, outcome: CapabilityResult["outcome"], code: string, reason: string) => results.set(capability, { capability, outcome, code, reason });
    const now = await this.current(trial);
    let rounds = 0, usage: RuntimeUsage | null = null;
    let left = trial.capabilities;
    if (!now || !same(now.target, trial)) {
      for (const capability of left) settle(capability, "unsure", "OUTDATED", "等着试的时候，引擎、版本、模型或职责的设置换了；要的话按现在的再试一次");
      left = [];
    } else for (const capability of left) {
      const known = offhand(capability, now.setup);
      if (known) settle(capability, "lacks", known.code, known.reason);
    }
    left = left.filter(item => !results.has(item));
    // One wrong answer may be a slip: a second, new question decides.
    while (left.length && rounds < 2) {
      const { turn, judged } = await this.askOnce(trial, now!.cwd, left);
      rounds++;
      usage = added(usage, turn?.usage ?? null);
      if (turn?.outcome !== "answered") {
        const [code, reason] = !turn ? ["RUNTIME_UNAVAILABLE", "这个服务没有在用这个引擎"]
          : turn.outcome === "refused" ? [turn.failure.category.toUpperCase(), unsureWords[turn.failure.category] ?? `引擎没有接：${turn.failure.summary.slice(0, 200)}`]
          : ["NO_OUTCOME", `这一轮没有正常结束：${turn.detail.slice(0, 200)}`];
        for (const capability of left) settle(capability, "unsure", code!, reason!);
        break;
      }
      for (const [capability, answer] of judged!)
        if (answer.passed) settle(capability, "has", "PASSED", rounds === 1 ? "当场做对了" : "第一次没做对，换一题做对了");
        else settle(capability, "lacks", answer.code, `换了一题，两次都没做成：${answer.reason}`);
      left = left.filter(item => results.get(item)!.outcome !== "has");
    }
    await this.finish(trial, trial.capabilities.map(capability => results.get(capability)!), rounds, usage);
  }
  private async askOnce(trial: CapabilityTrial, cwd: string | null, wanted: Capability[]): Promise<{ turn: CapabilityTrialTurnResult | null; judged?: Awaited<ReturnType<QuestionPaper["judge"]>> }> {
    const place = await this.deps.place(trial.projectId, trial, cwd);
    try {
      const paper = await writePaper(place.cwd, wanted);
      try {
        const turn = await place.ask(paper.prompt, paper.questionReply);
        return turn?.outcome === "answered" ? { turn, judged: await paper.judge(turn.text, turn.asked) } : { turn };
      } finally { await paper.close(); }
    } finally { await place.remove(); }
  }
  /** The same Role or Session as it is now; null when it is gone. */
  private async current(trial: CapabilityTrial): Promise<Resolved | null> {
    const reader: Principal = { actorId: "system:capability-trial", projectIds: [trial.projectId], permissions: [], identityKind: "agent" };
    try { return await this.resolve(reader, trial.projectId, trial.sessionId ? { sessionId: trial.sessionId } : { roleId: trial.roleId }); }
    catch (error) { if (error instanceof DomainError) return null; throw error; }
  }
}

const list = (items: readonly CapabilityStanding[]) => items.map(item => item.name).join("、");
function waysOut(missing: CapabilityStanding[], others: number): CapabilityWayOut[] {
  const browser = missing.find(item => item.result?.code === "NO_BROWSER_SKILL"), asking = missing.find(item => item.result?.code === "ASK_IN_TURN_OFF");
  const rest = missing.filter(item => item !== browser && item !== asking);
  return [
    { way: "add", words: [browser && `给职责加上 ${browserSkill} 这个 skill，就能打开本机页面`, asking && "在引擎配置里给这个职责打开当场提问",
      rest.length && `把缺的补上（换模型、装上工具），再试一次：${list(rest)}`].filter(Boolean).join("；") },
    { way: "change-engine", words: `换一个有${list(missing)}的引擎或模型来做` },
    { way: "change-person", words: others ? `交给已经试过、样样都有的会话（${others} 个）` : "换一个做得了的会话；现在还没有试过、样样都有的" },
    { way: "stop", words: "先不派，把任务改成不需要这些，或者停下来" },
  ];
}
