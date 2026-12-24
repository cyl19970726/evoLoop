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
import { APPROVE, DECLINE, GroupAddRefused, approvalQuestion, groupAddInputSchema, workOutPlan, type GroupAddInput, type WorkedOutPlan } from "./plan.js";

export type GroupAddStore = Pick<PgGroupAddPlans, "create" | "plan" | "byOperation" | "plans" | "steps" | "recordStep" | "approval" | "session" | "group">;
export interface GroupAddDeps {
  service: Pick<WorkflowService, "getProject" | "getRuntimeSession">;
  /** The project's team as it is now (project data the caller, already checked, may read). */
  teamNow(projectId: string): Promise<{ version: number; spec: import("@evoloop/contracts/team-spec").Team | null } | null>;
  store(projectId: string): GroupAddStore;
  roster(projectId: string): Promise<MessageGroup[]>;
  owner(projectId: string): Promise<string | null>;
  /** The project's group harness entry, if configured: its identity and the groups it lists, with their owners' labels. */
  harness(projectId: string): Promise<{ actorId: string; groups: Array<{ groupId: string; owners: Array<{ label: string }> }> } | null>;
  /** Whether the runtime grant for this actor, Role, scope, directory and model is configured and the directory allowed (as a reserve checks). */
  runtimeGranted(projectId: string, actorId: string, session: WorkedOutPlan["session"]): Promise<boolean>;
  directory(cwd: string): Promise<"missing" | "empty" | "not-empty">;
  /** The Sessions an identity of the identity file is limited to: null when it is not limited, "missing" when it is not there. */
  identitySessions(projectId: string, actorId: string): Promise<string[] | null | "missing">;
  /** The identity a Session actually signs with (the team binds a member only to that). */
  signer(projectId: string, sessionId: string): Promise<string | null>;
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
      return { roleId: session.roleId, cwd: session.cwd, authorizationScope: session.authorizationScope, state: session.state,
        // The profile in force, when the Session has one: the model and effort it runs with now.
        model: session.executionProfile?.revision.model ?? session.model ?? null, reasoningEffort: session.executionProfile?.revision.reasoningEffort ?? null };
    };
    const team = await deps.teamNow(p.projectId);
    const plan = await conflict(async () => workOutPlan(body.input, {
      projectId: p.projectId, planId, creator: principal.actorId, roster, templateSessionId, templateSession: await profile(templateSessionId),
      existingSession: body.input.session ? await profile(body.input.session) : null,
      team: team ? { version: team.version, spec: team.spec } : null, harnessActorId: (await deps.harness(p.projectId))?.actorId ?? null }));
    if (!plan.existingSession && await deps.directory(plan.cwd) === "not-empty") throw new DomainError("CONFLICT", `新会话的目录 ${plan.cwd} 已经有东西了：换一个 --short 或 --cwd`);
    const owner = await deps.owner(p.projectId);
    if (!owner) throw new DomainError("CONFLICT", "这个项目没有配置所有者（projectOwners）：没有人能同意加群");
    let approvalRequestId: string | null = null;
    if (owner !== principal.actorId) {
      approvalRequestId = planUuid(p.projectId, planId, "approval");
      const asked = await command(request, { type: "decision.request.create", projectId: p.projectId, operationId: planUuid(p.projectId, planId, "approval", "operation"),
        requestId: approvalRequestId, requestedFrom: owner, subject: `加一个群：${plan.group.label}`.slice(0, 240), question: approvalQuestion(plan, principal.actorId),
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
      const { model, reasoningEffort, ...session } = plan.session;
      if (!await run("session", { type: "runtime.session.reserve", sessionId: plan.sessionId, ...session, ...(model ? { model } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}), sandbox: "danger-full-access", approvalPolicy: "never" })) return view(p.projectId, record);
    }
    if (!await store.group(plan.groupId) && !await run("group", { type: "message.group.register", ...plan.group })) return view(p.projectId, record);
    const team = await deps.teamNow(p.projectId);
    const inTeam = team?.spec?.members.some(m => m.sessionId === plan.sessionId) ?? false;
    if (plan.team && !inTeam && team?.version === record.teamVersion && (await store.session(plan.sessionId))?.ready)
      await run("team", { type: "team.configure", expectedVersion: record.teamVersion, spec: plan.team.spec, reason: `加一个群：${plan.group.label}（清单 ${record.planId}）` });
    return view(p.projectId, record);
  });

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
    const refused = (step: GroupAddStepKey) => done[step]?.state === "refused" ? done[step]!.refusal! : null;
    const steps: GroupAddStepView[] = [];

    if (plan.existingSession) steps.push({ key: "grant", title: STEP_TITLES.grant, by: "person", status: "done", detail: `用这个群现有的会话 ${plan.sessionId}，不开新会话，不用另配` });
    else {
    const granted = await deps.runtimeGranted(projectId, record.createdBy, plan.session), dir = await deps.directory(plan.cwd);
    steps.push({ key: "grant", title: STEP_TITLES.grant, by: "person", status: session || (granted && dir === "empty") ? "done" : "todo",
      detail: session ? "会话已经开了" : [dir === "missing" ? `目录 ${plan.cwd} 还没建` : dir === "not-empty" ? `目录 ${plan.cwd} 已经有东西，不能用` : `目录 ${plan.cwd} 已建好，是空的`,
        granted ? `${record.createdBy} 在这个目录开这类会话的授权已经配好` : `还没有 ${record.createdBy} 在这个目录开这类会话的运行时授权`].join("；"),
      lines: [`mkdir -p ${plan.cwd}`, `私有 integrations 的 runtime.grants 加一项：${JSON.stringify({ projectId, actorId: record.createdBy, roleId: plan.session.roleId,
        authorizationScope: plan.session.authorizationScope, cwd: plan.cwd, sandbox: "danger-full-access", approvalPolicy: "never", ...(plan.session.model ? { model: plan.session.model } : {}) })}`,
        `目录要在本机允许的根目录里（allowedRoots）`] });
    }

    const listed = identity === null || (Array.isArray(identity) && identity.includes(plan.sessionId));
    const signs = !session || signer === plan.assistantActorId;
    steps.push({ key: "identity", title: STEP_TITLES.identity, by: "person", status: identity !== "missing" && listed && signs ? "done" : "todo",
      detail: identity === "missing" ? `身份文件里没有 ${plan.assistantActorId}` : [listed ? `身份 ${plan.assistantActorId} 可以用这个会话` : `身份 ${plan.assistantActorId} 的 sessionIds 还没列上 ${plan.sessionId}`,
        session ? (signs ? "会话用这个身份签名" : `会话签名的身份是 ${signer ?? "（读不出）"}，不是 ${plan.assistantActorId}：看运行时配置里这个会话用哪个身份`) : "会话开了以后再核它用哪个身份签名"].join("；"),
      lines: identity === null ? [] : [`私有身份文件：身份 ${plan.assistantActorId} 的 sessionIds 加上 "${plan.sessionId}"`] });

    if (plan.existingSession) steps.push({ key: "session", title: STEP_TITLES.session, by: "evoLoop", status: session?.ready ? "done" : "waiting",
      detail: !session ? `现有会话 ${plan.sessionId} 不在了：这份清单用不了，重新出一份` : session.ready ? `用现有会话 ${plan.sessionId}，已经 ready` : `现有会话 ${plan.sessionId} 现在是 ${session.state}，等它 ready` });
    else steps.push({ key: "session", title: STEP_TITLES.session, by: "evoLoop", status: session?.ready ? "done" : session ? "waiting" : refused("session") ? "refused" : "todo",
      detail: session ? (session.ready ? `会话 ${plan.sessionId} 已经 ready` : `会话 ${plan.sessionId} 已预留（${session.state}），等执行服务建好原生会话`)
        : refused("session") ?? `apply 时开会话 ${plan.sessionId}（职责 ${plan.session.roleId}${plan.session.model ? `，模型 ${plan.session.model}` : ""}，目录 ${plan.cwd}）` });

    steps.push({ key: "group", title: STEP_TITLES.group, by: "evoLoop", status: group ? "done" : refused("group") ? "refused" : "todo",
      detail: group ? `群 ${plan.groupId} 已登记（${group.state}）` : refused("group") ?? `apply 时把「${plan.group.label}」登记成试用，会话 ${plan.sessionId}` });

    const teamMoved = !!plan.team && !inTeam && !!teamNow && teamNow.version !== record.teamVersion;
    steps.push({ key: "team", title: STEP_TITLES.team, by: "evoLoop", status: inTeam ? "done" : teamMoved ? "refused" : refused("team") ? "refused" : session && !session.ready ? "waiting" : "todo",
      detail: inTeam ? `团队里已经有 ${plan.memberName}` : !plan.team ? `出清单时会话是成员 ${plan.memberName}，现在不在团队里了：重新出一份清单` : teamMoved ? `团队在出清单以后改过（版本 ${record.teamVersion} → ${teamNow!.version}），这份清单作废：重新出一份` :
        refused("team") ?? `${session?.ready ? "apply 时" : "会话 ready 以后"}在团队里加上：${plan.team?.added.join("；")}` });

    const harnessGroup = harness?.groups.find(g => g.groupId === plan.groupId);
    steps.push({ key: "harness", title: STEP_TITLES.harness, by: "person", status: harnessGroup && harnessGroup.owners.length ? "done" : "todo",
      detail: !harness ? "这个项目没有配群助手 harness" : harnessGroup ? (harnessGroup.owners.length ? `群助手配置里有这个群，负责人 ${harnessGroup.owners.map(o => o.label).join("、")}` : "群助手配置里有这个群，但没配负责人（owners）")
        : "群助手配置里还没有这个群",
      lines: [`私有 integrations 的 groupHarness.groups 加一项：${JSON.stringify({ groupId: plan.groupId, owners: input.ownerLabels.map(label => ({ senderId: `<${label} 的微信发言人标识>`, label })),
        dailyTodo: plan.group.audience !== "agency" })}`] });

    // Only this group's own health, reported after the plan, by the identity the plan names: another group's doorbell ringing proves nothing here.
    const reported = !!group?.healthReportedAt && group.healthReportedAt >= record.createdAt;
    const rang = reported && group!.healthReportedBy === plan.group.reporterActorId;
    steps.push({ key: "doorbell", title: STEP_TITLES.doorbell, by: "person", status: rang ? "done" : "todo",
      detail: rang ? `这个群的门铃报过健康（${group!.healthReportedAt}，${group!.healthReportedBy}）`
        : reported ? `这个群的健康是 ${group!.healthReportedBy} 报的，不是清单里的 ${plan.group.reporterActorId}：核对门铃用的身份` : "这个群的门铃还没报过健康",
      lines: [`实例上的门铃配置加上这个群：${plan.group.provider} 连接 ${plan.group.connectionId}，会话号 ${plan.group.conversationId} → 群 ${plan.groupId}，群助手会话 ${plan.sessionId}`,
        `门铃以 ${plan.group.reporterActorId} 报健康（清单里写的报告身份；登记的群只收它报的）`] });

    const pending = steps.find(s => s.status !== "done");
    const next = approval.state === "waiting" ? `等项目所有者（${approval.from}）回答“加一个群：${plan.group.label}”；先把人做的几步做了也行`
      : approval.state === "declined" ? "所有者选了先不加；要加就改好以后重新出一份清单" : approval.state === "withdrawn" ? "问所有者的请求撤回了：重新出一份清单"
      : !pending ? `都好了。群还在试用；改成正式（message.group.update，state active）由统筹决定，群助手 act 另外问使用者`
      : pending.by === "evoLoop" ? `evoloop group apply ${record.planId}` : `先做“${pending.title}”：${pending.detail}`;
    const undo: string[] = [];
    if (plan.team && inTeam) undo.push(`团队：去掉成员 ${plan.memberName} 和清单加的通道（team.configure，以当时的团队文件为准）`);
    if (group && group.state !== "retired") undo.push(`群名册：群 ${plan.groupId} 改成 retired（message.group.update，写明原因；退役是终态，记录保留）`);
    if (!plan.existingSession && session && session.state !== "closed") undo.push(`会话：关掉 ${plan.sessionId}（runtime.session.close；要 ready 以后才能关）`);
    return { planId: record.planId, createdBy: record.createdBy, createdAt: record.createdAt, input, plan, approval, steps, next, undo };
  }
}
