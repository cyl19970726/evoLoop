// Adding a group in a few lines (docs/architecture/group-assistant-harness.md §5.9): the plan worked out from a template group, and the routes
// with a stand-in for POST /api/commands. The real core path is tests/integration/group-add-apply.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { ZodError } from "zod";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { MessageGroup } from "@evoloop/contracts/message-groups";
import type { Team } from "@evoloop/contracts/team-spec";
import { planUuid, type GroupAddPlanRecord, type GroupAddStepRecord } from "@evoloop/adapter-postgres/group-add";
import { APPROVE, DECLINE, approvalQuestion, plannedCwd, teamHasPlanned, workOutPlan, type GroupAddInput } from "../src/group-add/plan.ts";
import { registerGroupAddRoutes, type GroupAddDeps, type GroupAddStore, type GroupAddView } from "../src/group-add/routes.ts";

const projectId = "10000000-0000-4000-8000-000000000001", templateGroup = "20000000-0000-4000-8000-000000000001";
const templateSession = "30000000-0000-4000-8000-000000000001", leaderSession = "30000000-0000-4000-8000-000000000002", roleId = "40000000-0000-4000-8000-000000000001";
const group = (more: Partial<MessageGroup> = {}): MessageGroup => ({ projectId, id: templateGroup, provider: "wechat", connectionId: "wx-main", conversationId: "a@chatroom",
  label: "甲群", conversationKind: "group", audience: "customer", ownerActorId: "lead", sessionId: templateSession, wake: "doorbell", reporterActorId: "doorbell",
  replyLimitMinutes: 10, connectionLabel: "主号", state: "active", trialUntil: null, stateNote: null, changedBy: "lead", health: null, healthReportedAt: null,
  healthReportedBy: null, registeredBy: "lead", version: 1, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", ...more });
const team: Team = {
  members: [{ name: "lead", roleId, actorId: "lead", sessionId: leaderSession }, { name: "group-a", roleId, actorId: "assistant", sessionId: templateSession }],
  routes: [{ from: "group-a", to: "lead", via: "direct" }],
  channels: [{ from: ["harness"], to: "group-a", steer: false, start: false }, { from: ["group-a"], to: "lead", steer: false, start: false }],
};
const input = (more: Partial<GroupAddInput> = {}): GroupAddInput => ({ like: templateGroup, shortName: "b", conversationId: "b@chatroom", label: "乙群",
  conversationKind: "group", ownerLabels: ["王经理"], ...more });
const facts = { projectId, planId: "50000000-0000-4000-8000-000000000001", creator: "lead", roster: [group()], templateSessionId: templateSession, existingSession: null, resume: null,
  templateSession: { roleId, cwd: "/work/groups/a", authorizationScope: "project", model: "gpt-x", reasoningEffort: "high" },
  team: { version: 3, spec: team }, harnessActorId: "harness" };

test("the plan copies the template: Role, identity, model, directory beside it, the template's routes and channels, and the way to and from its superior", () => {
  const plan = workOutPlan(input(), facts);
  assert.deepEqual([plan.memberName, plan.assistantActorId, plan.cwd, plan.session.model, plan.session.reasoningEffort], ["group-b", "assistant", "/work/groups/b", "gpt-x", "high"]);
  assert.equal(plan.sessionId, planUuid(projectId, facts.planId, "session"));
  assert.deepEqual([plan.group.provider, plan.group.connectionId, plan.group.wake, plan.group.reporterActorId, plan.group.state, plan.group.audience, plan.group.connectionLabel],
    ["wechat", "wx-main", "doorbell", "doorbell", "trial", "customer", "主号"], "the doorbell that reports health is the template's: the superior is a team channel, not the reporter");
  const spec = plan.team!.spec;
  assert.deepEqual(spec.members.at(-1), { name: "group-b", roleId, actorId: "assistant", sessionId: plan.sessionId });
  assert.deepEqual(spec.routes, [...team.routes, { from: "group-b", to: "lead", via: "direct" }]);
  assert.deepEqual(spec.channels, [
    { from: ["harness"], to: "group-a", steer: false, start: false },
    { from: ["group-a", "group-b"], to: "lead", steer: false, start: false },   // it→superior, as the template
    { from: ["harness"], to: "group-b", steer: false, start: false },             // harness→it, copied
    { from: ["lead"], to: "group-b", steer: false, start: false },                // superior→it, added
  ]);
  assert.equal(plan.team!.expectedVersion, 3);
  assert.match(approvalQuestion(plan, "lead", "p-1"), /照「甲群」的样子加一个群「乙群」[\s\S]*目录 \/work\/groups\/b[\s\S]*act/);
  assert.deepEqual([APPROVE, DECLINE], ["同意照这份做", "先不加"]);
});

test("the new assistant joins the template's squad, and the plan says what the squad brings it", () => {
  const spec: Team = { ...team, members: [...team.members, { name: "desk", roleId: "40000000-0000-4000-8000-000000000002", actorId: "desk-id", sessionId: "30000000-0000-4000-8000-000000000003" }],
    notices: { to: "lead", sender: "notice-bot", level: "all" }, squads: [{ name: "groups", title: "群助手", members: ["group-a"] }] };
  const joined = workOutPlan(input(), { ...facts, team: { version: 3, spec } });
  assert.deepEqual(joined.team!.spec.squads, [{ name: "groups", title: "群助手", members: ["group-a", "group-b"] }]);
  assert.match(joined.team!.lines.at(-1)!, /group-b 归在「群助手」里，这个组没有组长/);
  assert.deepEqual(joined.team!.lines.slice(0, 3), workOutPlan(input(), { ...facts, team: { version: 3, spec: { ...spec, squads: undefined } as never } }).team!.lines,
    "a squad without a leader changes nobody's reach");

  const led = workOutPlan(input(), { ...facts, team: { version: 3, spec: { ...spec, squads: [{ name: "groups", lead: "desk", members: ["group-a"] }] } } });
  assert.match(led.team!.lines[0]!, /desk（随时互发消息）/);
  assert.match(led.team!.lines[1]!, /desk（随时互发消息）/);
  assert.match(led.team!.lines.at(-1)!, /group-b 归在组 groups 里，组长是 desk/);

  // In the team but not in its squad: not all that was planned is there.
  const planned = joined.team!.spec, added = planned.members.at(-1)!;
  assert.equal(teamHasPlanned(planned, planned, added.name, added.sessionId!), true);
  assert.equal(teamHasPlanned({ ...planned, squads: spec.squads }, planned, added.name, added.sessionId!), false);
  // Renamed or moved since: the team's own choice, and nothing left to do.
  assert.equal(teamHasPlanned({ ...planned, squads: [{ name: "assistants", members: [added.name] }] }, planned, added.name, added.sessionId!), true);
  // The squad was dissolved since: there is none to put it in. Renamed without it, it is still left out.
  for (const squads of [undefined, [{ name: "others", members: ["desk"] }]])
    assert.equal(teamHasPlanned({ ...planned, squads }, planned, added.name, added.sessionId!), true);
  assert.equal(teamHasPlanned({ ...planned, squads: [{ name: "assistants", members: ["group-a"] }] }, planned, added.name, added.sessionId!), false);
  assert.equal(workOutPlan(input(), facts).team!.lines.length, 3, "a team without squads is told what it always was");
});

test("the plan is refused, nothing written, when the group is already on the roster, the template unusable, a name taken, or the directory outside", () => {
  const refused = (more: Partial<GroupAddInput>, f = facts) => assert.throws(() => workOutPlan(input(more), f), { code: "GROUP_ADD_REFUSED" });
  refused({ conversationId: "a@chatroom" });
  refused({ like: "20000000-0000-4000-8000-0000000000ff" });
  refused({ member: "group-a" });
  refused({ superior: "nobody" });
  refused({ cwd: "/elsewhere/b" });
  refused({ cwd: "/work/groups" });
  refused({}, { ...facts, creator: "someone-else" });   // the writer is not a member: name the superior
  refused({}, { ...facts, team: { version: 0, spec: null as never } });
  refused({ shortName: undefined });   // a new Session needs a short name
  assert.deepEqual(plannedCwd("/work/groups/a", "b", "/work/groups/sub/b"), { cwd: "/work/groups/sub/b", base: "/work/groups" });
  assert.match(workOutPlan(input({ label: "甲群", shortName: "c" }), facts).notes[0]!, /已经有一个叫「甲群」的群/);
  assert.equal(workOutPlan(input({ connectionId: "wx-other" }), facts).group.connectionLabel, null);
});

test("a template group not registered yet: its assistant's Session is the template, the group's own fields are filled in, the reporter is never guessed", () => {
  const unregistered = { ...facts, roster: [] };
  const filled = input({ like: undefined, likeSession: templateSession, provider: "wechat", connectionId: "wx-main", audience: "agency" });
  assert.throws(() => workOutPlan(filled, unregistered), (error: Error) => /--reporter/.test(error.message), "no template group to copy the reporter from: must be given");
  const plan = workOutPlan({ ...filled, reporter: "doorbell-b" }, unregistered);
  assert.deepEqual([plan.templateGroupId, plan.group.reporterActorId, plan.group.wake, plan.group.ownerActorId, plan.group.replyLimitMinutes, plan.group.connectionLabel],
    [null, "doorbell-b", "doorbell", "lead", 10, null]);
  assert.match(plan.notes[0]!, /群自己还没登记[\s\S]*不替它登记/);
  assert.equal(plan.team!.spec.members.at(-1)!.actorId, "assistant", "Role and identity still come from the template's team member");
  assert.match(approvalQuestion(plan, "lead", "p-1"), /照群助手会话 \S+（它的群还没登记）的样子[\s\S]*由 doorbell-b 报健康/);
  assert.throws(() => workOutPlan({ ...filled, provider: undefined, reporter: "d" }, unregistered), (error: Error) => /--provider/.test(error.message));
  assert.equal(workOutPlan(input({ reporter: "doorbell-own" }), facts).group.reporterActorId, "doorbell-own", "given: used instead of the template's");
});

test("a group whose assistant's Session exists: nothing opened, the team unchanged when the Session is a member already, added like its template when not", () => {
  const sessionB = "30000000-0000-4000-8000-0000000000bb";
  const existing = { roleId, cwd: "/work/groups/b-old", authorizationScope: "project", model: "gpt-x", reasoningEffort: null, state: "ready" };
  const inTeam = { ...team, members: [...team.members, { name: "group-b-old", roleId, actorId: "assistant", sessionId: sessionB }] };
  const own = workOutPlan(input({ like: undefined, session: sessionB, shortName: undefined, reporter: "doorbell-b", provider: "wechat", connectionId: "wx-main", audience: "customer" }),
    { ...facts, roster: [], templateSessionId: sessionB, existingSession: existing, team: { version: 3, spec: inTeam } });
  assert.deepEqual([own.existingSession, own.sessionId, own.team, own.memberName, own.cwd, own.session.cwd], [true, sessionB, null, "group-b-old", "/work/groups/b-old", "/work/groups/b-old"]);
  assert.match(approvalQuestion(own, "lead", "p-1"), /用这个群现有的群助手会话[\s\S]*团队不用改/);
  const added = workOutPlan(input({ session: sessionB }), { ...facts, existingSession: existing });
  assert.deepEqual([added.sessionId, added.team!.spec.members.at(-1)], [sessionB, { name: "group-b", roleId, actorId: "assistant", sessionId: sessionB }]);
  assert.throws(() => workOutPlan(input({ like: undefined, session: sessionB, reporter: "d", provider: "wechat", connectionId: "c", audience: "agency" }),
    { ...facts, roster: [], templateSessionId: sessionB, existingSession: existing }), (error: Error) => /不在团队里/.test(error.message), "not a member and no template to copy");
  assert.throws(() => workOutPlan(input({ session: templateSession }), { ...facts, existingSession: existing }), (error: Error) => /已经在服务群/.test(error.message));
});

// A store in memory and the facts the routes look at.
function fixture() {
  const plans: GroupAddPlanRecord[] = [], steps = new Map<string, GroupAddStepRecord>();
  const state = { approval: { state: "open", answer: null as string | null }, session: null as { state: string; ready: boolean } | null,
    group: null as { state: string; version: number; healthReportedAt: string | null; healthReportedBy: string | null } | null, team: { version: 3, spec: team } as { version: number; spec: Team },
    harness: null as Awaited<ReturnType<GroupAddDeps["harness"]>>, granted: true, directory: "empty" as "missing" | "empty" | "not-empty",
    identity: null as string[] | null | "missing", signer: null as string | null, templateSigning: "own" as "own" | "role" | "none", templateCommand: "/opt/evoloop/bin/evoloop" as string | null, signingEntry: null as string | null };
  const store: GroupAddStore = {
    create: async plan => { const found = plans.find(p => p.operationId === plan.operationId); if (found) return found; plans.push(plan); return plan; },
    plan: async id => plans.find(p => p.planId === id) ?? null,
    byOperation: async id => plans.find(p => p.operationId === id) ?? null,
    plans: async () => plans,
    steps: async () => Object.fromEntries([...steps].map(([k, v]) => [k, v])),
    recordStep: async (_p, step, result) => { steps.set(step, { step, attempts: (steps.get(step)?.attempts ?? 0) + (result.state === "refused" ? 1 : 0), ...result }); },
    approval: async () => ({ ...state.approval, answeredBy: "boss", answeredAt: null, requestedFrom: "boss", version: 1 }),
    session: async () => state.session ? { actorId: "lead", ...state.session } : null,
    // A registered group: as the plan meant it unless the test says otherwise (state.group may name another source or Session).
    group: async groupId => {
      const planned = (plans.find(p => p.groupId === groupId)?.plan as { group?: Record<string, unknown> } | undefined)?.group ?? {};
      return state.group ? { provider: planned.provider, connectionId: planned.connectionId, conversationId: planned.conversationId, sessionId: planned.sessionId,
        reporterActorId: planned.reporterActorId, ownerActorId: planned.ownerActorId, audience: planned.audience, ...state.group } as never : null;
    },
  };
  const deps: Omit<GroupAddDeps, "service"> = { store: () => store, roster: async () => [group()], teamNow: async () => state.team, owner: async () => "boss",
    harness: async () => state.harness, runtimeGranted: async () => state.granted, directory: async () => state.directory,
    identitySessions: async () => state.identity, signer: async () => state.signer, signing: async () => ({ how: state.templateSigning, command: state.templateCommand }),
    ownSigningEntry: async () => state.signingEntry, now: () => "2026-12-24T08:00:00.000Z" };
  return { plans, steps, state, store, deps };
}
const lead: Principal = { actorId: "lead", projectIds: [projectId], permissions: ["task", "session", "management"], decisions: true };

async function server(f: ReturnType<typeof fixture>, refuse: (command: Record<string, unknown>) => string | null = () => null) {
  const app = Fastify();
  const principals: Record<string, Principal> = { lead, lead2: { ...lead, actorId: "lead2" }, boss: { actorId: "boss", projectIds: [projectId], permissions: ["task"] }, member: { actorId: "m", projectIds: [projectId], permissions: ["task"] }, hub: { ...lead, origin: "hub" } };
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async request => { request.principal = principals[String(request.headers.authorization ?? "").replace("Bearer ", "")] ?? null; });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) return reply.code(400).send({ code: "INVALID" });
    if (error instanceof DomainError) return reply.code(error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : 409).send({ code: error.code, message: error.message });
    return reply.code(500).send({ code: "ERROR", message: String(error) });
  });
  const commands: Array<Record<string, unknown> & { as: string }> = [];
  app.post("/api/commands", async (request, reply) => {
    const body = request.body as Record<string, unknown>;
    commands.push({ ...body, as: request.principal!.actorId });
    const code = refuse(body);
    if (code) return reply.code(409).send({ status: "rejected", code, message: "refused" });
    // What core would leave behind, so apply's next look sees it.
    if (body.type === "runtime.session.reserve" && !f.state.session) f.state.session = { state: "reserved", ready: false };
    if (body.type === "message.group.register" && !f.state.group) f.state.group = { state: "trial", version: 1, healthReportedAt: null, healthReportedBy: null };
    if (body.type === "team.configure") f.state.team = { version: f.state.team.version + 1, spec: body.spec as Team };
    return { status: "applied" };
  });
  registerGroupAddRoutes(app, { ...f.deps, service: {
    getProject: async () => ({}) as never,
    getRuntimeSession: async () => ({ roleId, cwd: "/work/groups/a", authorizationScope: "project", model: "gpt-x", executionProfile: null }) as never } });
  const call = async (as: string, method: "GET" | "POST", url: string, payload?: unknown) => {
    const response = await app.inject({ method, url: `/api/projects/${projectId}/group-plans${url}`, headers: { authorization: `Bearer ${as}` }, ...(payload ? { payload } : {}) });
    return { status: response.statusCode, body: response.json() as GroupAddView & { code?: string; message?: string } };
  };
  return { app, commands, call };
}
const operationId = "60000000-0000-4000-8000-000000000001";

test("writing a plan asks the owner once and writes nothing else; the Leader only, never a Hub-signed identity", async () => {
  const f = fixture(), { commands, call } = await server(f);
  const created = await call("lead", "POST", "", { operationId, input: input() });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.deepEqual(commands.map(c => [c.type, c.as, c.requestedFrom, c.options]), [["decision.request.create", "lead", "boss", [APPROVE, DECLINE]]]);
  assert.equal(created.body.approval.state, "waiting");
  assert.match(created.body.next, /等项目所有者（boss）回答/);
  assert.equal((await call("lead", "POST", "", { operationId, input: input() })).status, 200);
  assert.equal(commands.length, 1, "the same operation reads the plan back, asks nothing again");
  assert.equal((await call("member", "POST", "", { operationId, input: input() })).status, 403);
  assert.equal((await call("hub", "POST", "", { operationId, input: input() })).status, 403);
  f.state.directory = "not-empty";
  assert.match((await call("lead", "POST", "", { operationId: "60000000-0000-4000-8000-000000000002", input: input() })).body.message!, /已经有东西了/);
});

test("apply waits for the owner's yes; then opens the Session, registers the group, and adds the member once the Session is ready; done steps are skipped", async () => {
  const f = fixture();
  let refuseReserve = true;
  const { commands, call } = await server(f, command => command.type === "runtime.session.reserve" && refuseReserve ? "FORBIDDEN" : null);
  f.state.granted = false; f.state.directory = "missing";
  const planId = (await call("lead", "POST", "", { operationId, input: input() })).body.planId;
  commands.length = 0;
  assert.match((await call("lead", "POST", `/${planId}/apply`)).body.message!, /等项目所有者（boss）回答/);
  f.state.approval = { state: "answered", answer: DECLINE };
  assert.match((await call("lead", "POST", `/${planId}/apply`)).body.message!, /先不加/);
  f.state.approval = { state: "answered", answer: APPROVE };
  assert.match((await call("lead", "POST", `/${planId}/apply`)).body.message!, /先做“运行时授权和目录”/, "no grant yet: nothing tried");
  assert.equal(commands.length, 0, "nothing sent without the owner's yes, nor without the grant");
  f.state.granted = true; f.state.directory = "empty";
  // Granted, and refused all the same: recorded; the next try is a new operation.
  let view = (await call("lead", "POST", `/${planId}/apply`)).body;
  assert.deepEqual([view.steps.find(s => s.key === "session")!.status, commands.map(c => c.type)], ["refused", ["runtime.session.reserve"]]);
  assert.match(view.next, /^lead 来 evoloop group apply .*（上次被拒：FORBIDDEN/);
  refuseReserve = false;
  view = (await call("lead", "POST", `/${planId}/apply`)).body;
  assert.equal(commands[1]!.operationId, planUuid(projectId, planId, "session", "1"), "a refused try is not replayed under its operation");
  assert.deepEqual(commands.slice(1).map(c => c.type), ["runtime.session.reserve", "message.group.register"], "the group is registered once the Session is reserved");
  assert.match(view.next, /等执行服务/);
  assert.match((await call("lead", "POST", `/${planId}/apply`)).body.message!, /这次没有可做的：会话已预留/, "the team binds only a ready Session");
  f.state.session = { state: "ready", ready: true };
  assert.match((await call("lead", "POST", `/${planId}/apply`)).body.message!, /先做“群助手身份和签名”/, "not signing as the assistant yet: nothing sent to be refused");
  f.state.signer = "assistant";
  view = (await call("lead", "POST", `/${planId}/apply`)).body;
  const configure = commands.at(-1)!;
  assert.deepEqual([configure.type, configure.expectedVersion, (configure.spec as Team).members.at(-1)!.name], ["team.configure", 3, "group-b"]);
  const before = commands.length;
  assert.match((await call("lead", "POST", `/${planId}/apply`)).body.message!, /先做“群助手配置”/);
  assert.equal(commands.length, before, "everything evoLoop does is done: nothing sent again");
  view = (await call("lead", "GET", `/${planId}`)).body;
  assert.deepEqual(view.steps.filter(s => s.by === "evoLoop").map(s => s.status), ["done", "done", "done"]);
  for (const what of [/团队：去掉成员 group-b/, /改成 retired/, /会话：关掉/, /runtime\.grants/, /门铃：去掉群/])
    assert.ok(view.undo.some(line => what.test(line)), `how to undo: ${what}`);
});

test("a team changed after the plan voids it; the people's steps are looked at again on each read", async () => {
  const f = fixture(), { commands, call } = await server(f);
  const planId = (await call("lead", "POST", "", { operationId, input: input() })).body.planId;
  f.state.approval = { state: "answered", answer: APPROVE };
  f.state.team = { version: 5, spec: team };
  commands.length = 0;
  // Looked at first: no Session opened, no group registered against a plan the team change voided.
  const voided = await call("lead", "POST", `/${planId}/apply`);
  assert.deepEqual([voided.status, commands.length], [409, 0]);
  assert.match(voided.body.message!, new RegExp(`版本 3 → 5[\\s\\S]*作废[\\s\\S]*--resume ${planId}[\\s\\S]*（会话还没开）`));
  f.state.session = { state: "ready", ready: true };
  f.state.group = { state: "trial", version: 1, healthReportedAt: null, healthReportedBy: null };
  let view = (await call("lead", "GET", `/${planId}`)).body;
  assert.match(view.steps.find(s => s.key === "team")!.detail, /团队在出清单以后改过（版本 3 → 5），这份清单作废[\s\S]*--resume/);
  assert.doesNotMatch(view.next, /group apply/, "not told to apply a plan that cannot go on");
  const people = () => Object.fromEntries(view.steps.filter(s => s.by === "person").map(s => [s.key, s.status]));
  f.state.session = null; f.state.identity = ["x"]; f.state.granted = false; f.state.directory = "missing";
  view = (await call("lead", "GET", `/${planId}`)).body;
  assert.deepEqual(people(), { grant: "todo", identity: "todo", harness: "todo", doorbell: "todo" });
  const harnessStep = view.steps.find(s => s.key === "harness")!;
  assert.equal(harnessStep.lines![0], "所有者点头以后才做：");
  const harnessLine = harnessStep.lines![1]!;
  assert.match(harnessLine, /<王经理的发言人标识>/, "sender ids are never known here: a placeholder");
  f.state.granted = true; f.state.directory = "empty"; f.state.identity = [view.plan.sessionId];
  assert.match(view.steps.find(s => s.key === "identity")!.lines!.join("\n"), new RegExp(`runtime\\.materialCli 加一项：.*"sessionId":"${view.plan.sessionId}","sessionActorId":"lead","cliActorId":"assistant"`),
    "the new Session's own signing entry is one of the lines to add");
  f.state.harness = { actorId: "harness", enabled: false, mode: "record", groups: [{ groupId: view.plan.groupId, owners: [{ label: "王经理" }] }] };
  view = (await call("lead", "GET", `/${planId}`)).body;
  assert.deepEqual([people().identity, people().harness], ["todo", "todo"], "no own signing entry yet; a harness entry that is off is not done");
  f.state.signingEntry = "assistant";
  f.state.harness = { ...f.state.harness!, enabled: true };
  f.state.group = { state: "trial", version: 1, healthReportedAt: "2026-12-24T09:00:00.000Z", healthReportedBy: "doorbell" };
  view = (await call("lead", "GET", `/${planId}`)).body;
  assert.deepEqual(people(), { grant: "done", identity: "done", harness: "done", doorbell: "done" });
  f.state.session = { state: "ready", ready: true }; f.state.signer = "someone-else";
  view = (await call("lead", "GET", `/${planId}`)).body;
  assert.match(view.steps.find(s => s.key === "identity")!.detail, /会话签名的身份是 someone-else，不是 assistant/);
});

test("with the group's existing Session nothing is reserved and the undo never closes it; the doorbell counts only this group's health from the plan's reporter", async () => {
  const f = fixture(), { commands, call } = await server(f);
  const sessionB = "30000000-0000-4000-8000-0000000000bb";
  const planId = (await call("lead", "POST", "", { operationId, input: input({ session: sessionB, shortName: undefined, member: "group-b" }) })).body.planId;
  f.state.approval = { state: "answered", answer: APPROVE };
  commands.length = 0;
  assert.match((await call("lead", "POST", `/${planId}/apply`)).body.message!, /现有的会话不在了/);
  assert.equal(commands.length, 0, "its Session is not there: nothing is sent, nothing opened");
  let view = (await call("lead", "GET", `/${planId}`)).body;
  assert.match(view.steps.find(s => s.key === "session")!.detail, /现有会话 .* 不在了/);
  f.state.session = { state: "ready", ready: true }; f.state.signer = "assistant";
  view = (await call("lead", "POST", `/${planId}/apply`)).body;
  assert.deepEqual(commands.map(c => c.type), ["message.group.register", "team.configure"], "no runtime.session.reserve");
  assert.equal((commands[0] as { sessionId?: string }).sessionId, sessionB);
  assert.equal(view.steps.find(s => s.key === "grant")!.status, "done");
  f.state.group = { state: "trial", version: 1, healthReportedAt: "2026-12-24T09:00:00.000Z", healthReportedBy: "doorbell-of-another-group" };
  view = (await call("lead", "GET", `/${planId}`)).body;
  const doorbell = view.steps.find(s => s.key === "doorbell")!;
  assert.deepEqual([doorbell.status, /不是清单里的 doorbell/.test(doorbell.detail)], ["todo", true]);
  f.state.group = { ...f.state.group, healthReportedBy: "doorbell" };
  view = (await call("lead", "GET", `/${planId}`)).body;
  assert.equal(view.steps.find(s => s.key === "doorbell")!.status, "done");
  assert.ok(!view.undo.some(line => line.includes("关掉")), "an existing Session is never closed by an undo");
});

test("review 2: with no channel of its own to the superior, the new member gets a new message-only one; it never joins a channel that steers or starts", () => {
  const steering = { ...team, channels: [{ from: ["someone"], to: "lead", steer: true, start: true }] };
  const plan = workOutPlan(input(), { ...facts, team: { version: 3, spec: steering } });
  assert.deepEqual(plan.team!.spec.channels, [
    { from: ["someone"], to: "lead", steer: true, start: true },          // untouched
    { from: ["group-b"], to: "lead", steer: false, start: false },        // its own, messages only
    { from: ["lead"], to: "group-b", steer: false, start: false },
    { from: ["harness"], to: "group-b", steer: false, start: false },
  ]);
  assert.deepEqual(plan.team!.gains, ["lead：发消息"], "granted by identity: worked out and said, every assistant of that identity gets it");
  assert.match(plan.team!.lines.at(-1)!, /身份 assistant 多出的（共用这个身份的其他群助手也会有）：lead：发消息/);
  // The template's own channel to the superior is joined as it is: the identity already has those rights, nothing more.
  const own = workOutPlan(input(), { ...facts, team: { version: 3, spec: { ...team, channels: [{ from: ["group-a"], to: "lead", steer: true, start: false }] } } });
  assert.deepEqual(own.team!.gains, []);
  assert.match(own.team!.lines[0]!, /group-b（身份 assistant）能找：lead（发消息、打断正在跑的一轮、交接（direct））/);
});

test("review 2: the owner's lines come from the team before and after: a between channel, and rights written under another assistant of the same identity", () => {
  const sessionX = "30000000-0000-4000-8000-0000000000cc";
  const spec: Team = { members: [...team.members, { name: "group-x", roleId, actorId: "assistant", sessionId: sessionX }], routes: [],
    channels: [{ between: ["group-a", "lead"], within: "project" }, { from: ["group-x"], to: "lead", steer: true, start: false }] };
  const plan = workOutPlan(input(), { ...facts, team: { version: 3, spec } });
  assert.ok(!plan.team!.spec.channels!.some(c => "to" in c && c.to === "lead" && c.from.includes("group-b")),
    "the identity already reaches the superior (written for group-x): no channel is added");
  assert.deepEqual(plan.team!.spec.channels![0], { between: ["group-a", "lead", "group-b"], within: "project" });
  assert.match(plan.team!.lines[0]!, /能找：lead（随时互发消息、发消息、打断正在跑的一轮）/, "everything the identity may do, wherever it is written");
  assert.match(plan.team!.lines[1]!, /能找 group-b 的：.*lead（随时互发消息/);
  assert.deepEqual(plan.team!.gains, []);
});

test("review 3: the owner reads the plan id, identity, whose example, the Session and its effort, reach before and after, and the lines a person adds", async () => {
  const text = approvalQuestion(workOutPlan(input(), facts), "lead", "p-1");
  for (const what of [/^清单 p-1：/, /身份 assistant（和 group-a 共用）/, /思考档位 high/, /开一个新的群助手会话 [0-9a-f-]{36}/, /职责和身份照 group-a。加完以后/, /会话号 b@chatroom/,
    /group-b（身份 assistant）能找：lead（发消息、交接（direct））/, /能找 group-b 的：harness（发消息）；lead（发消息）/, /不会多出权限/, /群从试用改成正式由统筹决定/])
    assert.match(text, what);
  assert.doesNotMatch(text, /改成正式.*另外问你/);
  // Through the route: the question carries the plan id and every config line, as the plan shows them.
  const f = fixture(), { call, commands } = await server(f);
  const view = (await call("lead", "POST", "", { operationId, input: input() })).body;
  const question = String(commands[0]!.question);
  assert.ok(question.startsWith(`清单 ${view.planId}`));
  for (const line of view.steps.flatMap(step => step.lines ?? []).filter(line => line.startsWith("私有") || line.startsWith("这个群的门铃")))
    assert.ok(question.includes(line), `the owner reads: ${line.slice(0, 40)}`);
  assert.doesNotMatch(question, /token/i);
});

test("review 4: a template that signs through its Role's entry is refused (a second Session would take it away); the new Session's own entry is a line to add", async () => {
  const f = fixture(), { call, commands } = await server(f);
  f.state.templateSigning = "role";
  const refused = await call("lead", "POST", "", { operationId, input: input() });
  assert.equal(refused.status, 409);
  assert.match(refused.body.message!, /不是靠它自己的 runtime\.materialCli 签名[\s\S]*模板会签不了名[\s\S]*"sessionId":"30000000-0000-4000-8000-000000000001"/);
  assert.equal(commands.length, 0, "nothing asked, nothing written");
  f.state.templateSigning = "own";
  const view = (await call("lead", "POST", "", { operationId, input: input() })).body;
  assert.match(view.steps.find(s => s.key === "identity")!.detail, /还没有自己的 runtime\.materialCli 一项/);
});

test("review 5: a retired group is not done and stops the plan; a member without its planned channels is not done; and the smaller checks", async () => {
  const f = fixture(), { call, commands } = await server(f);
  const planId = (await call("lead", "POST", "", { operationId, input: input() })).body.planId;
  f.state.approval = { state: "answered", answer: APPROVE };
  f.state.session = { state: "ready", ready: true }; f.state.signer = "assistant";
  f.state.group = { state: "retired", version: 2, healthReportedAt: null, healthReportedBy: null };
  commands.length = 0;
  assert.match((await call("lead", "POST", `/${planId}/apply`)).body.message!, /已经退役/);
  let view = (await call("lead", "GET", `/${planId}`)).body;
  assert.equal(commands.length, 0, "retired since: no member is added for it");
  assert.equal(view.steps.find(s => s.key === "group")!.status, "refused");
  f.state.group = { state: "trial", version: 1, healthReportedAt: null, healthReportedBy: null };
  const plan = view.plan;
  f.state.team = { version: 4, spec: { ...team, members: [...team.members, plan.team!.spec.members.at(-1)!] } };   // the member, none of its channels
  view = (await call("lead", "GET", `/${planId}`)).body;
  assert.deepEqual([view.steps.find(s => s.key === "team")!.status, /路线、通道或组没有都在/.test(view.steps.find(s => s.key === "team")!.detail)], ["waiting", true]);
  f.state.team = { version: 4, spec: plan.team!.spec };
  assert.equal((await call("lead", "GET", `/${planId}`)).body.steps.find(s => s.key === "team")!.status, "done");
  // Smaller: a conversation id core would refuse is refused before anything; apply by another identity; a directory filled since.
  assert.equal((await call("lead", "POST", "", { operationId: "60000000-0000-4000-8000-000000000009", input: input({ conversationId: "has space" }) })).status, 400);
  const g = fixture(), other = await server(g);
  const second = (await other.call("lead", "POST", "", { operationId, input: input() })).body.planId;
  g.state.approval = { state: "answered", answer: APPROVE }; g.state.directory = "not-empty";
  assert.match((await other.call("lead", "POST", `/${second}/apply`)).body.message!, /出清单以后放进了东西/);
  assert.equal(other.commands.filter(c => c.type === "runtime.session.reserve").length, 0);
});

test("review 1: every config change a plan gives, made in sample files, is read by the service's own readers: integrations, identities, the doorbell", async () => {
  const { loadIntegrations } = await import("../src/configuration.ts");
  const { parseAuthConfig } = await import("@evoloop/contracts");
  const { applyChanges } = await import("../src/group-add/config-changes.ts");
  const { configFrom } = await import(new URL("../../../scripts/ops/wechat-doorbell.mjs", import.meta.url).href) as { configFrom: (raw: unknown, dryRun: boolean) => Record<string, unknown> };
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "group-add-config-"));
  try {
    for (const harnessThere of [true, false]) {
      const f = fixture(), { call } = await server(f);
      f.state.identity = [templateSession];   // the assistant's identity lists its Sessions: the new one is added
      if (harnessThere) f.state.harness = { actorId: "harness", enabled: true, mode: "record" as const, groups: [] };
      const view = (await call("lead", "POST", "", { operationId, input: input({ ownerLabels: ["王 经理"] }) })).body;
      const changes = view.plan.changes;
      assert.deepEqual(changes.map(c => c.file === "integrations" ? c.at : c.file).sort(), ["doorbell", "groupHarness.groups", "identities", "runtime.grants", "runtime.materialCli"]);
      const sample = { runtime: { enabled: true, grants: [], materialCli: [{ projectId, sessionId: templateSession, sessionActorId: "lead", cliActorId: "assistant", command: "/opt/evoloop/bin/evoloop" }] },
        ...(harnessThere ? { groupHarness: [{ projectId, enabled: true, actorId: "harness", defect: { owner: "developer" }, groups: [] }] } : {}) };
      const identities = [{ token: "a".repeat(32), actorId: "assistant", projectIds: [projectId], permissions: ["task"], sessionIds: [templateSession] },
        { token: "b".repeat(32), actorId: "lead", projectIds: [projectId], permissions: ["task", "session", "management"] }];
      const made = applyChanges(sample, identities, changes);
      const file = join(dir, `integrations-${harnessThere}.json`);
      await writeFile(file, JSON.stringify(made.integrations));
      const read = await loadIntegrations(file, { allowedRoots: null });
      assert.equal(read.groupHarnessError ?? null, null, "the groupHarness section is read, not turned off");
      assert.ok(read.groupHarness?.find(e => e.projectId === projectId)?.groups.some(g => g.groupId === view.plan.groupId));
      assert.ok(read.runtime?.materialCli.some(e => e.sessionId === view.plan.sessionId && e.cliActorId === "assistant" && e.command === "/opt/evoloop/bin/evoloop"),
        "the new Session's own signing entry, with the template's command");
      assert.ok(read.hasRuntimeGrant({ projectId, actorId: "lead", roleId, authorizationScope: "project", cwd: view.plan.cwd, sandbox: "danger-full-access", model: "gpt-x", approvalPolicy: "never" }));
      assert.ok(parseAuthConfig(made.identities).find(e => e.actorId === "assistant")!.sessionIds!.includes(view.plan.sessionId));
      assert.equal(made.doorbells.length, 1);
      const bell = configFrom(made.doorbells[0], true);
      assert.deepEqual([bell.groupId, bell.sessionId, bell.conversationId, bell.unansweredSeconds], [view.plan.groupId, view.plan.sessionId, "b@chatroom", 600]);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("review 3: a plan voided halfway carries on: --resume uses the Session it opened and the group it registered; after the Session, anyone who decides applies", async () => {
  const f = fixture(), { call, commands } = await server(f);
  const first = (await call("lead", "POST", "", { operationId, input: input() })).body;
  f.state.approval = { state: "answered", answer: APPROVE };
  assert.match((await call("lead2", "POST", `/${first.planId}/apply`)).body.message!, /会话开之前由 lead 来 apply/, "before the Session: the writer only");
  await call("lead", "POST", `/${first.planId}/apply`);   // the Session reserved and the group registered
  f.state.session = { state: "ready", ready: true }; f.state.signer = "assistant";
  f.state.group = { state: "trial", version: 1, healthReportedAt: null, healthReportedBy: null };
  f.state.team = { version: 5, spec: team };                // someone changed the team meanwhile
  assert.equal((await call("lead2", "POST", `/${first.planId}/apply`)).status, 409, "voided: nothing done");
  commands.length = 0;
  const second = (await call("lead", "POST", "", { operationId: "60000000-0000-4000-8000-0000000000aa", input: input({ resume: first.planId }) })).body;
  assert.deepEqual([second.plan.sessionId, second.plan.groupId, second.plan.existingSession, second.plan.resumedFrom, second.plan.team!.expectedVersion],
    [first.plan.sessionId, first.plan.groupId, true, first.planId, 5]);
  assert.match(second.plan.notes.join(" "), /接着作废的清单 .* 做：用它开的会话 .*，用它登记的群/);
  assert.match(String(commands[0]!.question), new RegExp(`接着作废的清单 ${first.planId} 做`));
  commands.length = 0;
  await call("lead2", "POST", `/${second.planId}/apply`);   // the Session is there: another identity with the authority carries on
  assert.deepEqual(commands.map(c => [c.type, c.as]), [["team.configure", "lead2"]], "nothing opened or registered again");
  const undo = (await call("lead", "GET", `/${second.planId}`)).body.undo;
  assert.ok(undo.some(line => line.includes(`关掉 ${first.plan.sessionId}（上一份清单 ${first.planId} 开的）`)), "the Session the voided plan opened is closed by an undo of this one");
  assert.ok(undo.some(line => /runtime\.grants.*（上一份清单/.test(line)));
});

test("third review 1: the template's own signing line, the one exit that refuses a plan, is made in one place and read back as the service reads it", async () => {
  const { loadIntegrations } = await import("../src/configuration.ts");
  const { applyChanges } = await import("../src/group-add/config-changes.ts");
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const f = fixture(), { call } = await server(f);
  f.state.templateSigning = "role";
  const message = (await call("lead", "POST", "", { operationId, input: input() })).body.message!;
  const added = JSON.parse(/runtime\.materialCli 加一项：(\{.*\})$/.exec(message)![1]!) as Record<string, unknown>;
  assert.deepEqual([added.sessionId, added.cliActorId, added.command], [templateSession, "assistant", "/opt/evoloop/bin/evoloop"], "the command its Role entry uses");
  const dir = await mkdtemp(join(tmpdir(), "group-add-template-"));
  try {
    const file = join(dir, "integrations.json");
    await writeFile(file, JSON.stringify(applyChanges({ runtime: { enabled: true, grants: [], materialCli: [] } }, [], [{ file: "integrations", at: "runtime.materialCli", add: added }]).integrations));
    assert.ok((await loadIntegrations(file, { allowedRoots: null })).runtime?.materialCli.some(e => e.sessionId === templateSession));
  } finally { await rm(dir, { recursive: true, force: true }); }
  f.state.templateCommand = null;
  assert.match((await call("lead", "POST", "", { operationId, input: input() })).body.message!, /"command":"\/<填：evoloop CLI 的绝对路径/, "unknown: a placeholder in angle brackets");
});

test("third review 2: carrying on must be the same group: another conversation or Session is refused and named; a group registered otherwise is never built on", async () => {
  const f = fixture(), { call, commands } = await server(f);
  const first = (await call("lead", "POST", "", { operationId, input: input() })).body;
  f.state.approval = { state: "answered", answer: APPROVE };
  await call("lead", "POST", `/${first.planId}/apply`);
  f.state.session = { state: "ready", ready: true }; f.state.signer = "assistant";
  f.state.group = { state: "trial", version: 1, healthReportedAt: null, healthReportedBy: null };
  f.state.team = { version: 5, spec: team };
  const again = (more: Partial<GroupAddInput>, op: string) => call("lead", "POST", "", { operationId: op, input: input({ resume: first.planId, ...more }) });
  const otherConversation = await again({ conversationId: "c@chatroom" }, "60000000-0000-4000-8000-0000000000b1");
  assert.equal(otherConversation.status, 409);
  assert.match(otherConversation.body.message!, /会话号：这次 c@chatroom，上一份清单是 b@chatroom/);
  const otherSession = await again({ session: "30000000-0000-4000-8000-0000000000dd" }, "60000000-0000-4000-8000-0000000000b2");
  assert.match(otherSession.body.message!, /会话：这次 30000000-0000-4000-8000-0000000000dd/);
  // Registered against another Session meanwhile: not done, and apply adds no member on top of it.
  f.state.team = { version: 3, spec: team };
  f.state.group = { state: "trial", version: 1, healthReportedAt: null, healthReportedBy: null, sessionId: "30000000-0000-4000-8000-0000000000ee" } as never;
  commands.length = 0;
  assert.match((await call("lead", "POST", `/${first.planId}/apply`)).body.message!, /登记的群和清单不一样/);
  const view = (await call("lead", "GET", `/${first.planId}`)).body;
  assert.equal(commands.length, 0);
  const groupStep = view.steps.find(s => s.key === "group")!;
  assert.deepEqual([groupStep.status, /会话：这次 .*，登记的是 30000000-0000-4000-8000-0000000000ee/.test(groupStep.detail)], ["refused", true]);
});

test("third review 3: a project whose harness acts says so first, and does not promise to ask again; one that records still asks before act", async () => {
  for (const mode of ["act", "record"] as const) {
    const f = fixture(), { call, commands } = await server(f);
    f.state.harness = { actorId: "harness", enabled: true, mode, groups: [] };
    await call("lead", "POST", "", { operationId, input: input() });
    const question = String(commands[0]!.question);
    if (mode === "act") {
      assert.ok(question.startsWith("这个项目的防错已经在动手（群助手 harness 是 act），这个群一加进来也会动手。"));
      assert.doesNotMatch(question, /另外问你/);
    } else assert.match(question, /群助手正式开始干预（act）会另外问你/);
  }
});

test("third review, smaller: a question too long for a decision carries the points and the plan id; the full text stays with the plan; a refused reserve is applied again once granted", async () => {
  const many = Array.from({ length: 50 }, (_, i) => `sender-with-a-rather-long-name-for-this-test-${String(i).padStart(2, "0")}`);
  const crowded = { ...team, channels: [{ from: many, to: "group-a", steer: false, start: false }, ...team.channels!] };
  const f = fixture(), { call, commands } = await server(f, command => command.type === "runtime.session.reserve" ? "FORBIDDEN" : null);
  f.state.team = { version: 3, spec: crowded };
  const view = (await call("lead", "POST", "", { operationId, input: input() })).body;
  const asked = String(commands[0]!.question);
  assert.ok(view.plan.question.length > 4000 && asked.length <= 4000);
  for (const what of [new RegExp(`^清单 ${view.planId}`), /会话：开一个新的群助手会话/, /权限：身份 assistant/, /要改的私有配置：.*runtime\.grants/, new RegExp(`evoloop group plan ${view.planId}`)])
    assert.match(asked, what);
  f.state.approval = { state: "answered", answer: APPROVE };
  f.state.granted = false;
  assert.match((await call("lead", "POST", `/${view.planId}/apply`)).body.message!, /先做“运行时授权和目录”/, "no grant: that comes first, nothing tried");
  f.state.granted = true;
  let after = (await call("lead", "GET", `/${view.planId}`)).body;
  assert.equal(after.next, `lead 来 evoloop group apply ${view.planId}`, "granted now: apply");
  after = (await call("lead", "POST", `/${view.planId}/apply`)).body;
  assert.match(after.next, new RegExp(`^lead 来 evoloop group apply ${view.planId}（上次被拒：FORBIDDEN`), "refused all the same: apply again, saying why");
});

test("fourth review: a plan voided before its Session was opened resumes (its new Session is not compared); a registration used as it is must say the same", async () => {
  const f = fixture(), { call, commands } = await server(f);
  const first = (await call("lead", "POST", "", { operationId, input: input() })).body;
  f.state.approval = { state: "answered", answer: APPROVE };
  f.state.team = { version: 5, spec: team };   // changed while the owner was asked: voided before anything was opened
  assert.match((await call("lead", "POST", `/${first.planId}/apply`)).body.message!, /作废[\s\S]*--resume/);
  assert.equal(commands.filter(c => c.type !== "decision.request.create").length, 0);
  const second = await call("lead", "POST", "", { operationId: "60000000-0000-4000-8000-0000000000c1", input: input({ resume: first.planId }) });
  assert.equal(second.status, 200, second.body.message);
  assert.notEqual(second.body.plan.sessionId, first.plan.sessionId, "a Session of its own, as the voided plan never opened one");
  assert.equal(second.body.plan.groupId !== first.plan.groupId, true, "nor registered a group");
  // Registered by the voided plan with another reporter: kept as it is, so this plan must not say otherwise.
  const g = fixture(), other = await server(g);
  const voided = (await other.call("lead", "POST", "", { operationId, input: input() })).body;
  g.state.approval = { state: "answered", answer: APPROVE };
  await other.call("lead", "POST", `/${voided.planId}/apply`);
  g.state.team = { version: 5, spec: team };
  const differs = await other.call("lead", "POST", "", { operationId: "60000000-0000-4000-8000-0000000000c2", input: input({ resume: voided.planId, reporter: "doorbell-new", audience: "agency" }) });
  assert.equal(differs.status, 409);
  assert.match(differs.body.message!, /登记的群接着用，不会改[\s\S]*报健康的身份：这次 doorbell-new，已登记的是 doorbell[\s\S]*服务谁：这次 agency，已登记的是 customer/);
});

test("fourth review: the harness mode the owner was told is looked at again before registering; the owner reads the whole plan; the points name whom the member reaches", async () => {
  const f = fixture(), { call, commands } = await server(f);
  f.state.harness = { actorId: "harness", enabled: true, mode: "record", groups: [] };
  const planId = (await call("lead", "POST", "", { operationId, input: input() })).body.planId;
  f.state.approval = { state: "answered", answer: APPROVE };
  f.state.harness = { ...f.state.harness, mode: "act" };
  commands.length = 0;
  assert.match((await call("lead", "POST", `/${planId}/apply`)).body.message!, /从问所有者时的 record 变成了 act[\s\S]*作废/);
  assert.equal(commands.length, 0, "not registered under a mode the owner was not told about");
  f.state.harness = { ...f.state.harness, mode: "record" };
  await call("lead", "POST", `/${planId}/apply`);
  assert.deepEqual(commands.map(c => c.type), ["runtime.session.reserve", "message.group.register"]);
  // The owner, without management authority, reads the plan in full.
  const g = fixture(), owned = await server(g);
  const plan = (await owned.call("lead", "POST", "", { operationId, input: input() })).body;
  assert.equal((await owned.call("boss", "GET", `/${plan.planId}`)).status, 200);
  assert.equal((await owned.call("member", "GET", `/${plan.planId}`)).status, 403);
  // The points of a long question: whom the member reaches (and may interrupt), who reaches it.
  const { approvalSummary, workOutPlan: work } = await import("../src/group-add/plan.ts");
  const steering = { ...team, channels: [{ from: ["group-a"], to: "lead", steer: true, start: false }] };
  const summary = approvalSummary(work(input(), { ...facts, team: { version: 3, spec: steering } }), "lead", "p-1");
  assert.match(summary, /新成员：group-b（身份 assistant）能找：lead（发消息、打断正在跑的一轮/);
  assert.match(summary, /新成员：能找 group-b 的：/);
});

test("fifth review: voided while the owner is asked, the plan says so at once; carrying on withdraws that open question, and only once the new plan is sound", async () => {
  const f = fixture(), { call, commands } = await server(f);
  const first = (await call("lead", "POST", "", { operationId, input: input() })).body;
  f.state.team = { version: 5, spec: team };   // still open: f.state.approval is "open"
  assert.match((await call("lead", "GET", `/${first.planId}`)).body.next, /作废，问所有者的那条请求不用再答/);
  commands.length = 0;
  assert.equal((await call("lead", "POST", "", { operationId: "60000000-0000-4000-8000-0000000000d1", input: input({ resume: first.planId, conversationId: "c@chatroom" }) })).status, 409);
  assert.equal(commands.length, 0, "a refused resume withdraws nothing");
  await call("lead", "POST", "", { operationId: "60000000-0000-4000-8000-0000000000d2", input: input({ resume: first.planId }) });
  assert.deepEqual(commands.map(c => [c.type, c.requestId === first.approval.requestId]), [["decision.request.withdraw", true], ["decision.request.create", false]]);
});

test("sixth review: the situation is read right: a closed or unknown Session, and an existing Session that left the team", async () => {
  const f = fixture(), { call, commands } = await server(f);
  const planId = (await call("lead", "POST", "", { operationId, input: input() })).body.planId;
  f.state.approval = { state: "answered", answer: APPROVE };
  f.state.session = { state: "closed", ready: false };
  commands.length = 0;
  assert.match((await call("lead", "POST", `/${planId}/apply`)).body.message!, /会话已经关了[\s\S]*重新出一份清单/);
  assert.equal(commands.length, 0, "nothing registered on a closed Session");
  f.state.group = { state: "trial", version: 1, healthReportedAt: null, healthReportedBy: null };
  assert.match((await call("lead", "GET", `/${planId}`)).body.next, /先让这个群退役/, "registered there already: retire the group first");
  f.state.group = null;
  f.state.session = { state: "unknown", ready: false };
  assert.match((await call("lead", "GET", `/${planId}`)).body.next, /状态未知[\s\S]*先查清/);
  // A group whose existing Session was a member: removed from the team since, the plan is not 'all done' and says so.
  const g = fixture(), other = await server(g);
  const sessionB = "30000000-0000-4000-8000-0000000000bb";
  const member = { name: "group-b-old", roleId, actorId: "assistant", sessionId: sessionB };
  g.state.team = { version: 3, spec: { ...team, members: [...team.members, member] } };
  const plan = (await other.call("lead", "POST", "", { operationId, input: input({ session: sessionB, shortName: undefined }) })).body;
  assert.equal(plan.plan.team, null, "a member already: the team is not changed");
  g.state.approval = { state: "answered", answer: APPROVE };
  g.state.session = { state: "ready", ready: true }; g.state.signer = "assistant";
  g.state.group = { state: "trial", version: 1, healthReportedAt: "2026-12-24T09:00:00.000Z", healthReportedBy: "doorbell" };
  g.state.harness = { actorId: "harness", enabled: true, mode: "record", groups: [{ groupId: plan.plan.groupId, owners: [{ label: "王经理" }] }] };
  assert.match((await other.call("lead", "GET", `/${plan.planId}`)).body.next, /^都好了/);
  g.state.team = { version: 4, spec: team };   // removed
  assert.match((await other.call("lead", "GET", `/${plan.planId}`)).body.next, /现在不是了/);
});
