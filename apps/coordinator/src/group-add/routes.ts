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
function sourceDiff(mine: WorkedOutPlan["group"], other: { provider: string; connectionId: string; conversationId: string; sessionId: string }, what: string): string[] {
  const names = { provider: "软件", connectionId: "连接", conversationId: "会话号", sessionId: "会话" } as const;
  return (Object.keys(names) as Array<keyof typeof names>).filter(k => mine[k] !== other[k]).map(k => `${names[k]}：这次 ${mine[k]}，${what}是 ${other[k]}`);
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
      const differs = sourceDiff(plan.group, voided.group, "上一份清单").concat(registered ? sourceDiff(plan.group, registered, "已登记的群") : []);
      if (resume.sessionId && plan.sessionId !== resume.sessionId) differs.push(`会话：这次 ${plan.sessionId}，上一份清单开的是 ${resume.sessionId}`);
      if (differs.length) throw new DomainError("CONFLICT", `接着做的必须是同一个群，这几项不一样：${[...new Set(differs)].join("；")}`);
    }
    // A second live Session of the template's Role takes a Role-level signing entry away from the template: stopped here, before anything.
    const templateSigning = await deps.signing(p.projectId, templateSessionId);
    if (!plan.existingSession && templateSigning.how !== "own") {
      throw new DomainError("CONFLICT", `模板会话 ${templateSessionId} 不是靠它自己的 runtime.materialCli 签名的：新会话一开，这个职责就有两个在用的会话，模板会签不了名，正在用的群助手会停下。`
        + `先给模板会话加上它自己的一项再出清单。${changeLine(signingChange(p.projectId, templateSessionId, templateProfile.actorId, plan.assistantActorId, templateSigning.command))}`);
    }
    if (!plan.existingSession && await deps.directory(plan.cwd) === "not-empty") throw new DomainError("CONFLICT", `新会话的目录 ${plan.cwd} 已经有东西了：换一个 --short 或 --cwd`);
    plan.changes = await changesFor(p.projectId, plan, principal.actorId, existingProfile?.actorId ?? null, templateSigning.command, !!harness);
    const acting = !!harness?.enabled && harness.mode === "act";
    plan.question = approvalQuestion(plan, principal.actorId, planId, acting);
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
    await leader(request, p.projectId);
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
    const approval = await approvalOf(store, record);
    if (approval.state !== "approved")
      throw new DomainError("CONFLICT", approval.state === "waiting" ? `项目所有者（${approval.from}）还没同意这份清单：等回答“加一个群”那条决定请求` :
        approval.state === "declined" ? "项目所有者选了先不加：要加就改好以后重新出一份清单" : "问所有者的那条请求已经撤回：重新出一份清单");
    const plan = record.plan as unknown as WorkedOutPlan;
    // First of all, before anything is opened or registered: a team changed since the plan voids it, and nothing is done.
    const teamFirst = await deps.teamNow(p.projectId);
    if (plan.team && !teamHasPlanned(teamFirst?.spec ?? null, plan.team.spec, plan.memberName, plan.sessionId) && teamFirst?.version !== record.teamVersion)
      throw new DomainError("CONFLICT", `团队在出清单以后改过（版本 ${record.teamVersion} → ${teamFirst?.version ?? 0}），这份清单作废，这次什么都没做。`
        + `重新出一份接着做：同样填一遍，加上 --resume ${record.planId}（它开过的会话、登记过的群会接着用）`);
    // The new Session is reserved by whoever applies, and its own signing entry names that identity: until it is opened, only the writer.
    // Once it is there, anyone who may decide carries on.
    if (!plan.existingSession && principal.actorId !== record.createdBy && !await store.session(plan.sessionId))
      throw new DomainError("CONFLICT", `这份清单的新会话按 ${record.createdBy} 的授权和签名配置算的：会话开之前由 ${record.createdBy} 来 apply`);
    const steps = await store.steps(record.planId);
    const run = async (step: GroupAddStepKey, body: Record<string, unknown>): Promise<boolean> => {
      const operationId = planUuid(p.projectId, record.planId, step, String(steps[step]?.attempts ?? 0));
      const done = await command(request, { ...body, projectId: p.projectId, operationId });
      await store.recordStep(record.planId, step, done.ok ? { state: "applied", operationId, refusal: null, actorId: principal.actorId, at: deps.now() }
        : { state: "refused", operationId, refusal: `${done.code}: ${done.message}`.slice(0, 500), actorId: principal.actorId, at: deps.now() });
      return done.ok;
    };
    // In order, stopping at the first that is refused or must wait: the group needs the Session, the team member a ready Session.
    // A group that already has its assistant's Session: nothing is opened; its registration waits for that Session to be there.
    if (plan.existingSession && !await store.session(plan.sessionId)) return view(p.projectId, record);
    if (!plan.existingSession && !await store.session(plan.sessionId)) {
      if (await deps.directory(plan.cwd) === "not-empty") throw new DomainError("CONFLICT", `新会话的目录 ${plan.cwd} 出清单以后放进了东西：不开会话，换一个目录重新出清单`);
      const { model, reasoningEffort, ...session } = plan.session;
      if (!await run("session", { type: "runtime.session.reserve", sessionId: plan.sessionId, ...session, ...(model ? { model } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}), sandbox: "danger-full-access", approvalPolicy: "never" })) return view(p.projectId, record);
    }
    const registered = await store.group(plan.groupId);
    if (registered?.state === "retired") return view(p.projectId, record);   // retired since: nothing more is done for it
    if (registered && sourceDiff(plan.group, registered, "").length) return view(p.projectId, record);   // registered otherwise: never built on
    if (!registered && !await run("group", { type: "message.group.register", ...plan.group })) return view(p.projectId, record);
    const team = await deps.teamNow(p.projectId);
    const inTeam = team?.spec?.members.some(m => m.sessionId === plan.sessionId) ?? false;
    // The team binds a member only to a ready Session that signs as it: until then this waits, rather than being sent to be refused.
    if (plan.team && !inTeam && team?.version === record.teamVersion && (await store.session(plan.sessionId))?.ready
        && await deps.signer(p.projectId, plan.sessionId) === plan.assistantActorId)
      await run("team", { type: "team.configure", expectedVersion: record.teamVersion, spec: plan.team.spec, reason: `加一个群：${plan.group.label}（清单 ${record.planId}）` });
    return view(p.projectId, record);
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
  async function view(projectId: string, record: GroupAddPlanRecord): Promise<GroupAddView> {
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

    let granted = false;
    if (plan.existingSession) steps.push({ key: "grant", title: STEP_TITLES.grant, by: "person", status: "done", detail: `用这个群现有的会话 ${plan.sessionId}，不开新会话，不用另配` });
    else {
    granted = await deps.runtimeGranted(projectId, record.createdBy, plan.session);
    const dir = await deps.directory(plan.cwd);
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
      detail: teamDone ? `团队里已经有 ${plan.memberName} 和清单上的通道` : teamMoved ? `团队在出清单以后改过（版本 ${record.teamVersion} → ${teamNow!.version}），这份清单作废：同样填一遍，加上 --resume ${record.planId} 重新出一份接着做`
        : inTeam && plan.team ? `团队里有 ${plan.memberName}，但清单上的路线或通道没有都在：由统筹用 team.configure 补齐（照清单的团队配置），或者加 --resume ${record.planId} 重新出一份清单`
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

    const pending = steps.find(s => s.status !== "done");
    // A refused command step is tried again by apply (under its next operation) once what it waited on is done: the grant for the Session; a
    // refused registration or team change as it is. Not a retired or different group, nor a team changed since the plan.
    const retryable = (key: string) => (key === "session" && !!refused("session") && steps.find(s => s.key === "grant")?.status === "done")
      || (key === "group" && !!refused("group") && !group) || (key === "team" && !!refused("team") && !teamMoved);
    const status = (key: string) => steps.find(s => s.key === key)?.status;
    // The first of evoLoop's steps apply can take now: what it needs is done (the grant for the Session; the Session for the group; a ready
    // Session that signs as the assistant for the member). A person's step that none of them needs does not hold it back.
    const ready = (key: string) => key === "session" ? status("grant") === "done" : key === "group" ? !!session : status("identity") === "done" && !!session?.ready;
    const runnable = steps.find(step => step.by === "evoLoop" && (step.status === "todo" || retryable(step.key)) && ready(step.key));
    const next = approval.state === "waiting" ? `等项目所有者（${approval.from}）回答“加一个群：${plan.group.label}”；先把人做的几步做了也行`
      : approval.state === "declined" ? "所有者选了先不加；要加就改好以后重新出一份清单" : approval.state === "withdrawn" ? "问所有者的请求撤回了：重新出一份清单"
      : !pending ? `都好了。群还在试用；改成正式（message.group.update，state active）由统筹决定，群助手 act 另外问使用者`
      // apply only when it can move a step on; a step that is refused or waits on something else says what to do instead.
      : runnable ? `evoloop group apply ${record.planId}${runnable.status === "refused" ? `（上次被拒：${runnable.detail}）` : ""}`
      : `先处理“${pending.title}”：${pending.detail}`;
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
    return { planId: record.planId, createdBy: record.createdBy, createdAt: record.createdAt, input, plan, approval, steps, next, undo };
  }
}
