// 群助手, part 2 (docs/architecture/group-assistant-harness.md §5.9): add a group in a few lines.
//   POST .../group-plans            work out the plan from a template group; ask the project owner once (a decision request); write nothing else
//   GET  .../group-plans[/:planId]   the plan, each of its seven steps looked at again as things are now
//   POST .../group-plans/:planId/apply  once the owner agreed: the three steps evoLoop takes, each through POST /api/commands as the caller,
//                                    so every check a person's own command meets applies; fixed operations, a done step is skipped
// The other four steps are the instance's private files: shown as the lines to add, never written here.
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { hasDecisionAuthority, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { MessageGroup } from "@evoloop/contracts/message-groups";
import type { WorkflowService } from "@evoloop/core";
import { GroupAddConflict, planUuid, type GroupAddPlanRecord, type GroupAddStepKey, type PgGroupAddPlans } from "@evoloop/adapter-postgres/group-add";
import { changeLine, senderPlaceholder, signingChange, type ConfigChange } from "./config-changes.js";
import { nextStep, type Situation } from "./next.js";
import { APPROVE, DECLINE, GroupAddRefused, approvalQuestion, approvalSummary, groupAddInputSchema, teamHasPlanned, workOutPlan, type GroupAddInput, type WorkedOutPlan } from "./plan.js";

export type GroupAddStore = Pick<PgGroupAddPlans, "create" | "plan" | "byOperation" | "plans" | "steps" | "recordStep" | "approval" | "session" | "group">;
export interface GroupAddDeps {
  service: Pick<WorkflowService, "getProject" | "getRuntimeSession">;
  /** The project's team as it is now (project data the caller, already checked, may read). */
  teamNow(projectId: string): Promise<{ version: number; spec: import("@evoloop/contracts/team-spec").Team | null } | null>;
  store(projectId: string): GroupAddStore;
  roster(projectId: string): Promise<MessageGroup[]>;
  owner(projectId: string): Promise<string | null>;
  /** The project's group harness entry, if configured: its identity and the groups it lists, with their owners' labels. */
  harness(projectId: string): Promise<{ actorId: string; enabled: boolean; mode: "record" | "act"; groups: Array<{ groupId: string; owners: Array<{ label: string }> }> } | null>;
  /** Whether the runtime grant for this actor, Role, scope, directory and model is configured and the directory allowed (as a reserve checks). */
  runtimeGranted(projectId: string, actorId: string, session: WorkedOutPlan["session"]): Promise<boolean>;
  directory(cwd: string): Promise<"missing" | "empty" | "not-empty">;
  /** The Sessions an identity of the identity file is limited to: null when it is not limited, "missing" when it is not there. */
  identitySessions(projectId: string, actorId: string): Promise<string[] | null | "missing">;
  /** The identity a Session actually signs with (the team binds a member only to that). */
  signer(projectId: string, sessionId: string): Promise<string | null>;
  /**
   * How a Session signs now: through its own runtime.materialCli entry (`own`), or through its Role's entry while it is the Role's only live
   * Session (`role`: a second live Session of that Role takes it away), or not at all.
   */
  signing(projectId: string, sessionId: string): Promise<{ how: "own" | "role" | "none"; command: string | null }>;
  /** The identity a Session's own runtime.materialCli entry names (its ID and the identity that reserved it), if there is one. */
  ownSigningEntry(projectId: string, sessionId: string, sessionActorId: string): Promise<string | null>;
  now(): string;
}

type StepStatus = "done" | "todo" | "waiting" | "refused";
export interface GroupAddStepView { key: string; title: string; by: "evoLoop" | "person"; status: StepStatus; detail: string; lines?: string[] }
export interface GroupAddView {
  planId: string; createdBy: string; createdAt: string; input: GroupAddInput; plan: WorkedOutPlan;
  approval: { state: "approved" | "waiting" | "declined" | "withdrawn"; requestId: string | null; from: string | null; answeredAt: string | null };
  steps: GroupAddStepView[]; next: string; undo: string[];
}

const id = z.uuid();
const STEP_TITLES = { grant: "运行时授权和目录", identity: "群助手身份", session: "开会话", group: "登记群（试用）", team: "加成员和通道", harness: "群助手配置（防错）", doorbell: "门铃" } as const;

/** Where two records of a group's source and Session differ, named in words. */
function sourceDiff(mine: WorkedOutPlan["group"], other: { provider: string; connectionId: string; conversationId: string; sessionId: string }, what: string,
  withSession = true): string[] {
  const names = { provider: "软件", connectionId: "连接", conversationId: "会话号", ...(withSession ? { sessionId: "会话" } : {}) } as Record<string, string>;
  return (Object.keys(names) as Array<"provider" | "connectionId" | "conversationId" | "sessionId">).filter(k => mine[k] !== other[k]).map(k => `${names[k]}：这次 ${mine[k]}，${what}是 ${other[k]}`);
}
/**
 * A registration that is used as it is (carrying on from a voided plan) and never changed: who reports its health, its owner and whom it
 * serves must be what this plan says, or the plan would say something the roster does not.
 */
function settingsDiff(mine: WorkedOutPlan["group"], registered: { reporterActorId: string | null; ownerActorId: string; audience: string }): string[] {
  const out: string[] = [];
  if (mine.reporterActorId !== registered.reporterActorId) out.push(`报健康的身份：这次 ${mine.reporterActorId}，已登记的是 ${registered.reporterActorId ?? "（没有）"}`);
  if (mine.ownerActorId !== registered.ownerActorId) out.push(`本群负责人：这次 ${mine.ownerActorId}，已登记的是 ${registered.ownerActorId}`);
  if (mine.audience !== registered.audience) out.push(`服务谁：这次 ${mine.audience}，已登记的是 ${registered.audience}`);
  return out;
}

export function registerGroupAddRoutes(app: FastifyInstance, deps: GroupAddDeps): void {
  const base = "/api/projects/:projectId/group-plans";
  const leader = async (request: FastifyRequest, projectId: string): Promise<Principal> => {
    const principal = request.principal;
    if (!principal) throw new DomainError("FORBIDDEN", "Sign in first");
    await deps.service.getProject(principal, projectId);
    if (!hasDecisionAuthority(principal, projectId, "management")) throw new DomainError("FORBIDDEN", "Adding a group is a management decision");
    // Each step is sent on as the caller's own command (POST /api/commands); an identity the Hub signed for one request cannot be.
    if (principal.origin === "hub") throw new DomainError("FORBIDDEN", "Add a group with this coordinator's own identity: its steps are sent on as your own commands, which a Hub-signed identity cannot be");
    return principal;
  };
  /** One command through the same route a person's command takes, as the caller. */
  const command = async (request: FastifyRequest, body: Record<string, unknown>): Promise<{ ok: true } | { ok: false; code: string; message: string }> => {
    const response = await app.inject({ method: "POST", url: "/api/commands", headers: { authorization: request.headers.authorization ?? "", "content-type": "application/json" }, payload: body });
    const result = response.json() as { status?: string; code?: string; message?: string };
    if (response.statusCode === 200 && result.status !== "rejected") return { ok: true };
    return { ok: false, code: result.code ?? `HTTP_${response.statusCode}`, message: (result.message ?? "").slice(0, 400) };
  };
  const conflict = async <T>(work: () => Promise<T>): Promise<T> => {
    try { return await work(); } catch (error) {
      if (error instanceof GroupAddRefused || error instanceof GroupAddConflict) throw new DomainError("CONFLICT", error.message);
      throw error;
    }
  };

  app.post(base, async request => {
    const p = z.strictObject({ projectId: id }).parse(request.params);
    const body = z.strictObject({ operationId: id, input: groupAddInputSchema }).parse(request.body);
    const principal = await leader(request, p.projectId);
    const store = deps.store(p.projectId);
    const existing = await store.byOperation(body.operationId);
    if (existing) return view(p.projectId, await conflict(() => store.create({ ...existing, input: body.input, createdBy: principal.actorId })));
    const planId = planUuid(p.projectId, body.operationId, "plan");
    const roster = await deps.roster(p.projectId);
    // The template's Session: the template group's, the one named, or, for a group whose Session exists, that Session itself.
    const templateGroup = body.input.like ? roster.find(g => g.id === body.input.like) : undefined;
    if (body.input.like && !templateGroup) throw new DomainError("CONFLICT", "模板群不在群名册上（或已退役）：换一个在岗的群，或用 --like-session 指一个群助手会话");
    const templateSessionId = templateGroup?.sessionId ?? body.input.likeSession ?? body.input.session!;
    const profile = async (sessionId: string) => {
      const session = await deps.service.getRuntimeSession(principal, p.projectId, sessionId);
      return { roleId: session.roleId, cwd: session.cwd, authorizationScope: session.authorizationScope, state: session.state, actorId: session.actorId,
        // The profile in force, when the Session has one: the model and effort it runs with now.
        model: session.executionProfile?.revision.model ?? session.model ?? null, reasoningEffort: session.executionProfile?.revision.reasoningEffort ?? null };
    };
    const team = await deps.teamNow(p.projectId), harness = await deps.harness(p.projectId);
    // Carrying on from a plan voided halfway: its Session and its registered group are used as they are, not opened or registered again.
    let resume: { planId: string; sessionId: string | null; groupId: string | null } | null = null;
    if (body.input.resume) {
      const voided = await store.plan(body.input.resume);
      if (!voided) throw new DomainError("NOT_FOUND", `没有清单 ${body.input.resume}`);
      const group = await store.group(voided.groupId);
      resume = { planId: voided.planId, sessionId: await store.session(voided.sessionId) ? voided.sessionId : null,
        groupId: group && group.state !== "retired" ? voided.groupId : null };

    }
    const templateProfile = await profile(templateSessionId);
    if (templateProfile.state === "closed") throw new DomainError("CONFLICT", `模板会话 ${templateSessionId} 已经关了：换一个在用的群助手当模板`);
    const existingId = body.input.session ?? resume?.sessionId ?? null;
    const existingProfile = existingId ? await profile(existingId) : null;
    if (existingProfile?.state === "closed") throw new DomainError("CONFLICT", `会话 ${existingId} 已经关了：用不了`);
    const plan = await conflict(async () => workOutPlan(body.input, {
      projectId: p.projectId, planId, creator: principal.actorId, roster, templateSessionId, templateSession: templateProfile, existingSession: existingProfile,
      team: team ? { version: team.version, spec: team.spec } : null, harnessActorId: harness?.actorId ?? null, resume }));
    // Carrying on must be the same group: the source and Session the voided plan registered (or meant to), or another group's messages would
    // wake this assistant. Any difference is refused, named.
    if (resume) {
      const voided = (await store.plan(resume.planId))!.plan as unknown as WorkedOutPlan;
      const registered = resume.groupId ? await store.group(resume.groupId) : null;
      // Its Session is compared only when the voided plan opened one: before that, this plan works out a Session of its own, as it should.
      const differs = sourceDiff(plan.group, voided.group, "上一份清单", !!resume.sessionId)
        .concat(registered ? [...sourceDiff(plan.group, registered, "已登记的群"), ...settingsDiff(plan.group, registered)] : []);
      if (resume.sessionId && plan.sessionId !== resume.sessionId) differs.push(`会话：这次 ${plan.sessionId}，上一份清单开的是 ${resume.sessionId}`);
      if (differs.length) throw new DomainError("CONFLICT", `接着做的必须是同一个群、同样的登记（登记的群接着用，不会改）。这几项不一样：${[...new Set(differs)].join("；")}`);
    }
    // A second live Session of the template's Role takes a Role-level signing entry away from the template: stopped here, before anything.
    const templateSigning = await deps.signing(p.projectId, templateSessionId);
    if (!plan.existingSession && templateSigning.how !== "own") {
      throw new DomainError("CONFLICT", `模板会话 ${templateSessionId} 不是靠它自己的 runtime.materialCli 签名的：新会话一开，这个职责就有两个在用的会话，模板会签不了名，正在用的群助手会停下。`
        + `先问项目所有者，同意了再给模板会话加上它自己的一项，然后再出清单：${changeLine(signingChange(p.projectId, templateSessionId, templateProfile.actorId, plan.assistantActorId, templateSigning.command))}`);
    }
    if (!plan.existingSession && await deps.directory(plan.cwd) === "not-empty") throw new DomainError("CONFLICT", `新会话的目录 ${plan.cwd} 已经有东西了：换一个 --short 或 --cwd`);
    plan.changes = await changesFor(p.projectId, plan, principal.actorId, existingProfile?.actorId ?? null, templateSigning.command, !!harness);
    plan.harnessMode = harness?.enabled ? harness.mode : "none";
    const acting = plan.harnessMode === "act";
    plan.question = approvalQuestion(plan, principal.actorId, planId, acting);
    // Carrying on: the voided plan's question, if still open, no longer counts. Withdrawn now that this plan is sound, so the owner is
    // not left answering it.
    if (resume) {
      const voided = (await store.plan(resume.planId))!;
      const asked = voided.approvalRequestId ? await store.approval(voided.approvalRequestId) : null;
      if (asked?.state === "open") {
        const withdrawn = await command(request, { type: "decision.request.withdraw", projectId: p.projectId, operationId: planUuid(p.projectId, voided.planId, "approval", "withdraw", String(asked.version)),
          requestId: voided.approvalRequestId, expectedVersion: asked.version, reason: `清单 ${voided.planId} 作废，接着做的清单另问` });
        if (!withdrawn.ok) throw new DomainError("CONFLICT", `作废清单的那条决定请求没能撤回（${withdrawn.code}）：${withdrawn.message}`);
      }
    }
    const owner = await deps.owner(p.projectId);
    if (!owner) throw new DomainError("CONFLICT", "这个项目没有配置所有者（projectOwners）：没有人能同意加群");
    let approvalRequestId: string | null = null;
    if (owner !== principal.actorId) {
      approvalRequestId = planUuid(p.projectId, planId, "approval");
      const asked = await command(request, { type: "decision.request.create", projectId: p.projectId, operationId: planUuid(p.projectId, planId, "approval", "operation"),
        requestId: approvalRequestId, requestedFrom: owner, subject: `加一个群：${plan.group.label}`.slice(0, 240), question: plan.question.length <= 4000 ? plan.question : approvalSummary(plan, principal.actorId, planId, acting),
        options: [APPROVE, DECLINE] });
      if (!asked.ok) throw new DomainError("CONFLICT", `没能问项目所有者（${asked.code}）：${asked.message}`);
    }
    const written = await conflict(() => store.create({ planId, operationId: body.operationId, createdBy: principal.actorId, createdAt: deps.now(),
      templateGroupId: plan.templateGroupId, templateSessionId: plan.templateSessionId, groupId: plan.groupId, sessionId: plan.sessionId,
      teamVersion: plan.team?.expectedVersion ?? team?.version ?? 0,
      input: body.input as unknown as Record<string, unknown>, plan: plan as unknown as Record<string, unknown>, approvalRequestId }));
    return view(p.projectId, written);
  });

  app.get(base, async request => {
    const p = z.strictObject({ projectId: id }).parse(request.params);
    const q = z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(20) }).parse(request.query);
    await leader(request, p.projectId);
    const plans = await deps.store(p.projectId).plans(q.limit);
    return { items: await Promise.all(plans.map(plan => view(p.projectId, plan))) };
  });

  app.get(`${base}/:planId`, async request => {
    const p = z.strictObject({ projectId: id, planId: id }).parse(request.params);
    // The owner reads the plan they are asked about in full, without management authority; anyone else reads as the Leader does.
    const principal = request.principal;
    if (!principal) throw new DomainError("FORBIDDEN", "Sign in first");
    await deps.service.getProject(principal, p.projectId);
    if (principal.actorId !== await deps.owner(p.projectId) && !hasDecisionAuthority(principal, p.projectId, "management"))
      throw new DomainError("FORBIDDEN", "A plan to add a group is read by the Leader or the project owner");
    const plan = await deps.store(p.projectId).plan(p.planId);
    if (!plan) throw new DomainError("NOT_FOUND", "No such plan");
    return view(p.projectId, plan);
  });

  app.post(`${base}/:planId/apply`, async request => {
    const p = z.strictObject({ projectId: id, planId: id }).parse(request.params);
    const principal = await leader(request, p.projectId);
    const store = deps.store(p.projectId);
    const record = await store.plan(p.planId);
    if (!record) throw new DomainError("NOT_FOUND", "No such plan");
    const plan = record.plan as unknown as WorkedOutPlan;
    const steps = await store.steps(record.planId);
    const run = async (step: GroupAddStepKey, body: Record<string, unknown>): Promise<boolean> => {
      const operationId = planUuid(p.projectId, record.planId, step, String(steps[step]?.attempts ?? 0));
      const done = await command(request, { ...body, projectId: p.projectId, operationId });
      await store.recordStep(record.planId, step, done.ok ? { state: "applied", operationId, refusal: null, actorId: principal.actorId, at: deps.now() }
        : { state: "refused", operationId, refusal: `${done.code}: ${done.message}`.slice(0, 500), actorId: principal.actorId, at: deps.now() });
      return done.ok;
    };
    // Only what nextStep names (next.ts), the same that the plan's read says: each step taken, then the situation looked at again.
    for (let taken = 0; ; taken++) {
      const { situation, view: now } = await look(p.projectId, record);
      const next = nextStep(situation);
      if (!next.run) {
        if (taken > 0 || next.who === "nobody") return now;
        throw new DomainError("CONFLICT", `这次没有可做的：${next.say}`);
      }
      // The new Session is reserved by whoever applies, and its own signing entry names that identity: until it is opened, the writer only.
      if (next.run === "session" && principal.actorId !== record.createdBy)
        throw new DomainError("CONFLICT", `这份清单的新会话按 ${record.createdBy} 的授权和签名配置算的：会话开之前由 ${record.createdBy} 来 apply`);
      const ok = next.run === "session" ? await run("session", { type: "runtime.session.reserve", sessionId: plan.sessionId, roleId: plan.session.roleId, cwd: plan.session.cwd,
          authorizationScope: plan.session.authorizationScope, ...(plan.session.model ? { model: plan.session.model } : {}),
          ...(plan.session.reasoningEffort ? { reasoningEffort: plan.session.reasoningEffort } : {}), sandbox: "danger-full-access", approvalPolicy: "never" })
        : next.run === "group" ? await run("group", { type: "message.group.register", ...plan.group })
        : await run("team", { type: "team.configure", expectedVersion: record.teamVersion, spec: plan.team!.spec, reason: `加一个群：${plan.group.label}（清单 ${record.planId}）` });
      if (!ok || taken >= 2) return (await look(p.projectId, record)).view;
    }
  });

  /**
   * The private lines a person adds for this plan, worked out once when it is written: the owner reads exactly these, and each read of the
   * plan shows them again. Placeholders stand for what evoLoop cannot know (paths, WeChat sender ids); no token is ever one of them.
   */
  async function changesFor(projectId: string, plan: WorkedOutPlan, writer: string, existingActor: string | null, command: string | null, harnessEntry: boolean): Promise<ConfigChange[]> {
    const changes: ConfigChange[] = [];
    if (!plan.existingSession) changes.push({ file: "integrations", at: "runtime.grants", add: { projectId, actorId: writer, roleId: plan.session.roleId,
      authorizationScope: plan.session.authorizationScope, cwd: plan.cwd, sandbox: "danger-full-access", approvalPolicy: "never", ...(plan.session.model ? { model: plan.session.model } : {}) } });
    if (Array.isArray(await deps.identitySessions(projectId, plan.assistantActorId)))
      changes.push({ file: "identities", actorId: plan.assistantActorId, projectId, addSessionId: plan.sessionId });
    // The Session's own signing entry, for the identity that reserved it; the command as the template's entry has it.
    const sessionActor = plan.existingSession ? existingActor : writer;
    if (!sessionActor || await deps.ownSigningEntry(projectId, plan.sessionId, sessionActor) !== plan.assistantActorId)
      changes.push(signingChange(projectId, plan.sessionId, sessionActor, plan.assistantActorId, command));
    changes.push({ file: "integrations", at: "groupHarness.groups", projectId,
      add: { groupId: plan.groupId, owners: plan.ownerLabels.map(label => ({ senderId: senderPlaceholder(label), label })), dailyTodo: plan.group.audience !== "agency" },
      ...(harnessEntry ? {} : { entryIfMissing: { projectId, enabled: false, mode: "record", actorId: "<群助手 harness 的身份>", defect: { owner: "<缺陷任务的负责人（开发职责）>" }, groups: [] } }) });
    if (plan.group.wake === "doorbell") {
      const key = plan.memberName.replace(/^group-/, "").replace(/[^a-z0-9-]/g, "-").replace(/^[^a-z]+/, "").slice(0, 41) || "group";
      changes.push({ file: "doorbell", whole: { mode: "dry-run", groupKey: key, groupId: plan.groupId, conversationId: plan.group.conversationId, projectId,
        sessionId: plan.sessionId, owner: plan.group.ownerActorId, wechatPath: "/<填：wechat.py 的绝对路径>", cliPath: `/<填：以 ${plan.group.reporterActorId} 身份运行的 evoloop CLI 的绝对路径>`,
        stateDir: "/<填：这个群门铃的状态目录>", pollSeconds: 30, unansweredSeconds: plan.group.replyLimitMinutes * 60, unansweredDecisions: true, healthTimeZone: "Asia/Shanghai" } });
    }
    return changes;
  }

  async function approvalOf(store: GroupAddStore, record: GroupAddPlanRecord): Promise<GroupAddView["approval"]> {
    if (!record.approvalRequestId) return { state: "approved", requestId: null, from: record.createdBy, answeredAt: record.createdAt };
    const asked = await store.approval(record.approvalRequestId);
    const state = !asked || asked.state === "open" ? "waiting" : asked.state === "withdrawn" ? "withdrawn" : asked.answer === APPROVE ? "approved" : "declined";
    return { state, requestId: record.approvalRequestId, from: asked?.requestedFrom ?? null, answeredAt: asked?.answeredAt ?? null };
  }

  /** The plan with each step looked at again now. */
  async function view(projectId: string, record: GroupAddPlanRecord): Promise<GroupAddView> { return (await look(projectId, record)).view; }
  /** Each step looked at again now, and the situation the next step is decided from (next.ts): the read and apply decide alike. */
  async function look(projectId: string, record: GroupAddPlanRecord): Promise<{ view: GroupAddView; situation: Situation }> {
    const store = deps.store(projectId);
    const plan = record.plan as unknown as WorkedOutPlan, input = record.input as unknown as GroupAddInput;
    const [approval, done, session, group, harness, identity] = await Promise.all([approvalOf(store, record), store.steps(record.planId), store.session(plan.sessionId),
      store.group(plan.groupId), deps.harness(projectId), deps.identitySessions(projectId, plan.assistantActorId)]);
    const signer = session ? await deps.signer(projectId, plan.sessionId) : null;
    const teamNow = await deps.teamNow(projectId);
    const inTeam = teamNow?.spec?.members.some(m => m.sessionId === plan.sessionId) ?? false;
    const teamDone = plan.team ? teamHasPlanned(teamNow?.spec ?? null, plan.team.spec, plan.memberName, plan.sessionId) : inTeam;
    // The Session's own signing entry names the identity that reserved it: the plan's writer for a new one, the Session's own for an existing one.
    const sessionActor = plan.existingSession ? session?.actorId ?? null : record.createdBy;
    const signingEntry = sessionActor ? await deps.ownSigningEntry(projectId, plan.sessionId, sessionActor) : null;
    // The lines a person adds, exactly as the owner read them (worked out when the plan was written).
    const linesOf = (pick: (change: ConfigChange) => boolean) => (plan.changes ?? []).filter(pick).map(changeLine);
    const refused = (step: GroupAddStepKey) => done[step]?.state === "refused" ? done[step]!.refusal! : null;
    const steps: GroupAddStepView[] = [];

    let granted = false, dir: "missing" | "empty" | "not-empty" = "missing";
    if (plan.existingSession) steps.push({ key: "grant", title: STEP_TITLES.grant, by: "person", status: "done", detail: `用这个群现有的会话 ${plan.sessionId}，不开新会话，不用另配` });
    else {
    granted = await deps.runtimeGranted(projectId, record.createdBy, plan.session);
    dir = await deps.directory(plan.cwd);
    steps.push({ key: "grant", title: STEP_TITLES.grant, by: "person", status: session || (granted && dir === "empty") ? "done" : "todo",
      detail: session ? "会话已经开了" : [dir === "missing" ? `目录 ${plan.cwd} 还没建` : dir === "not-empty" ? `目录 ${plan.cwd} 已经有东西，不能用` : `目录 ${plan.cwd} 已建好，是空的`,
        granted ? `${record.createdBy} 在这个目录开这类会话的授权已经配好` : `还没有 ${record.createdBy} 在这个目录开这类会话的运行时授权`].join("；"),
      lines: [`mkdir -p ${plan.cwd}`, ...linesOf(c => c.file === "integrations" && c.at === "runtime.grants"), `目录要在本机允许的根目录里（allowedRoots）`] });
    }

    const listed = identity === null || (Array.isArray(identity) && identity.includes(plan.sessionId));
    // Signing: once the Session is there, what it actually signs with; before, whether its own runtime.materialCli entry is configured.
    const signs = session ? signer === plan.assistantActorId : signingEntry === plan.assistantActorId;
    steps.push({ key: "identity", title: STEP_TITLES.identity, by: "person", status: identity !== "missing" && listed && signs ? "done" : "todo",
      detail: identity === "missing" ? `身份文件里没有 ${plan.assistantActorId}` : [listed ? `身份 ${plan.assistantActorId} 可以用这个会话` : `身份 ${plan.assistantActorId} 的 sessionIds 还没列上 ${plan.sessionId}`,
        session ? (signs ? "会话用这个身份签名" : `会话签名的身份是 ${signer ?? "（读不出）"}，不是 ${plan.assistantActorId}：给它加上自己的 runtime.materialCli 一项`)
          : signs ? "会话自己的 runtime.materialCli 一项已经配好" : "会话还没有自己的 runtime.materialCli 一项：和模板同职责，没有它就签不了名，加成员会一直被拒"].join("；"),
      lines: linesOf(c => c.file === "identities" || (c.file === "integrations" && c.at === "runtime.materialCli")) });

    if (plan.existingSession) steps.push({ key: "session", title: STEP_TITLES.session, by: "evoLoop", status: session?.ready ? "done" : "waiting",
      detail: !session ? `现有会话 ${plan.sessionId} 不在了：这份清单用不了，重新出一份` : session.ready ? `用现有会话 ${plan.sessionId}，已经 ready` : `现有会话 ${plan.sessionId} 现在是 ${session.state}，等它 ready` });
    else steps.push({ key: "session", title: STEP_TITLES.session, by: "evoLoop", status: session?.ready ? "done" : session ? "waiting" : refused("session") ? "refused" : "todo",
      detail: session ? (session.ready ? `会话 ${plan.sessionId} 已经 ready` : `会话 ${plan.sessionId} 已预留（${session.state}），等执行服务建好原生会话`)
        : refused("session") ?? `apply 时开会话 ${plan.sessionId}（职责 ${plan.session.roleId}${plan.session.model ? `，模型 ${plan.session.model}` : ""}，目录 ${plan.cwd}）` });

    // In the roster is not enough: the source and Session it was registered with must be the plan's, item by item.
    const groupDiff = group ? sourceDiff(plan.group, group, "登记的") : [];
    steps.push({ key: "group", title: STEP_TITLES.group, by: "evoLoop",
      status: group?.state === "retired" || groupDiff.length ? "refused" : group ? "done" : refused("group") ? "refused" : "todo",
      detail: group?.state === "retired" ? `群 ${plan.groupId} 已经退役（终态）：这份清单不再往下做；还要加这个群就重新出一份清单`
        : groupDiff.length ? `群 ${plan.groupId} 登记的和清单不一样（${groupDiff.join("；")}）：不往下做，先查清是不是同一个群`
        : group ? `群 ${plan.groupId} 已登记（${group.state}，${group.provider} 连接 ${group.connectionId} 会话号 ${group.conversationId}，会话 ${group.sessionId}）`
        : refused("group") ?? `apply 时把「${plan.group.label}」登记成试用，会话 ${plan.sessionId}` });

    const teamMoved = !!plan.team && !inTeam && !!teamNow && teamNow.version !== record.teamVersion;
    const waitsSigner = !!session?.ready && signer !== plan.assistantActorId;
    steps.push({ key: "team", title: STEP_TITLES.team, by: "evoLoop",
      status: teamDone ? "done" : teamMoved ? "refused" : refused("team") ? "refused" : (session && !session.ready) || waitsSigner || (inTeam && plan.team) ? "waiting" : "todo",
      detail: teamDone ? `团队里已经有 ${plan.memberName}，清单上的路线、通道和组都在` : teamMoved ? `团队在出清单以后改过（版本 ${record.teamVersion} → ${teamNow!.version}），这份清单作废：同样填一遍，加上 --resume ${record.planId} 重新出一份接着做`
        : inTeam && plan.team ? `团队里有 ${plan.memberName}，但清单上的路线、通道或组没有都在：由统筹用 team.configure 补齐（照清单的团队配置），或者加 --resume ${record.planId} 重新出一份清单`
        : !plan.team ? `出清单时会话是成员 ${plan.memberName}，现在不在团队里了：重新出一份清单`
        : waitsSigner ? `会话签名的身份还不是 ${plan.assistantActorId}：先做“群助手身份”那一步，再 apply` :
        refused("team") ?? `${session?.ready ? "apply 时" : "会话 ready 以后"}在团队里加上：${plan.team?.lines.join("；")}` });

    const harnessGroup = harness?.groups.find(g => g.groupId === plan.groupId);
    steps.push({ key: "harness", title: STEP_TITLES.harness, by: "person", status: harness?.enabled && harnessGroup && harnessGroup.owners.length ? "done" : "todo",
      detail: !harness ? "这个项目没有配群助手 harness" : !harness.enabled ? "群助手 harness 的条目没开（enabled: false）" : harnessGroup ? (harnessGroup.owners.length ? `群助手配置里有这个群，负责人 ${harnessGroup.owners.map(o => o.label).join("、")}` : "群助手配置里有这个群，但没配负责人（owners）")
        : "群助手配置里还没有这个群",
      lines: linesOf(c => c.file === "integrations" && c.at === "groupHarness.groups") });

    // Only this group's own health, reported after the plan, by the identity the plan names: another group's doorbell ringing proves nothing here.
    const reported = !!group?.healthReportedAt && group.healthReportedAt >= record.createdAt;
    const rang = reported && group!.healthReportedBy === plan.group.reporterActorId;
    steps.push({ key: "doorbell", title: STEP_TITLES.doorbell, by: "person", status: rang ? "done" : "todo",
      detail: rang ? `这个群的门铃报过健康（${group!.healthReportedAt}，${group!.healthReportedBy}）`
        : reported ? `这个群的健康是 ${group!.healthReportedBy} 报的，不是清单里的 ${plan.group.reporterActorId}：核对门铃用的身份` : "这个群的门铃还没报过健康",
      lines: [...linesOf(c => c.file === "doorbell"),
        `门铃以 ${plan.group.reporterActorId} 报健康（清单里写的报告身份；登记的群只收它报的）`] });

    // The private lines are part of what the owner agrees to: each person's step says so above its lines.
    for (const step of steps) if (step.by === "person" && step.lines?.length) step.lines.unshift("所有者点头以后才做：");
    // What comes next, decided in one place (next.ts) from the same facts the steps show; apply takes the step it names.
    const modeOf = (entry: typeof harness) => !entry || !entry.enabled ? "none" as const : entry.mode;
    const situation: Situation = {
      planId: record.planId, writer: record.createdBy, approval: approval.state, owner: approval.from,
      teamChanged: plan.team && !teamDone && !inTeam && teamNow && teamNow.version !== record.teamVersion ? { from: record.teamVersion, to: teamNow.version } : null,
      modeChanged: plan.harnessMode !== undefined && plan.harnessMode !== modeOf(harness) ? { told: plan.harnessMode, now: modeOf(harness) } : null,
      acting: modeOf(harness) === "act", existingSession: plan.existingSession,
      session: !session ? (plan.existingSession ? "gone" : "none") : session.ready ? "ready" : session.state === "closed" || session.state === "closing" ? "closed"
        : session.state === "unknown" ? "unknown" : "reserved",
      directoryFilled: !plan.existingSession && !session && dir === "not-empty",
      grant: plan.existingSession || !!session || (granted && dir === "empty"),
      identity: identity !== "missing" && listed && (signingEntry === plan.assistantActorId || (!!session && signer === plan.assistantActorId)),
      signs: session ? signer === plan.assistantActorId : null,
      group: !group ? "none" : group.state === "retired" ? "retired" : "registered", groupDiff,
      team: !plan.team ? (inTeam ? "not-needed" : "gone") : teamDone ? "done" : inTeam ? "partial" : "none",
      harness: !!harness?.enabled && !!harnessGroup?.owners.length, doorbell: rang,
      refused: Object.fromEntries((["session", "group", "team"] as const).flatMap(k => refused(k) ? [[k, refused(k)!]] : [])),
    };
    const next = nextStep(situation).say;
    const undo: string[] = [];
    if (plan.team && inTeam) undo.push(`团队：去掉成员 ${plan.memberName} 和清单加的通道（team.configure，以当时的团队文件为准）`);
    if (group && group.state !== "retired") undo.push(`群名册：群 ${plan.groupId} 改成 retired（message.group.update，写明原因；退役是终态，记录保留）`);
    // The private lines a person added, taken out again by a person: evoLoop never writes those files.
    if (harnessGroup) undo.push(`私有 integrations：去掉 groupHarness.groups 里群 ${plan.groupId} 那一项`);
    if (rang || group) undo.push(`门铃：去掉群 ${plan.groupId}（会话号 ${plan.group.conversationId}）那一项`);
    if (signingEntry) undo.push(`私有 integrations：去掉 runtime.materialCli 里会话 ${plan.sessionId} 那一项`);
    if (Array.isArray(identity) && identity.includes(plan.sessionId)) undo.push(`私有身份文件：身份 ${plan.assistantActorId} 的 sessionIds 去掉 "${plan.sessionId}"`);
    // A Session this plan opened, or the plan it carries on from opened: closed by an undo. A group's own existing Session never is.
    const opened = !plan.existingSession || plan.sessionFromResumed, by = plan.sessionFromResumed ? `（上一份清单 ${plan.resumedFrom} 开的）` : "";
    if (opened && (session || granted)) undo.push(`私有 integrations：去掉 runtime.grants 里目录 ${plan.cwd} 那一项${by}（还有用到它的会话就留着）`);
    if (opened && session && session.state !== "closed") undo.push(`会话：关掉 ${plan.sessionId}${by}（runtime.session.close；要 ready 以后才能关）`);
    return { situation, view: { planId: record.planId, createdBy: record.createdBy, createdAt: record.createdAt, input, plan, approval, steps, next, undo } };
  }
}
