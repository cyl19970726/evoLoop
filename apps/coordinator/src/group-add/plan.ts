// 群助手, part 2 (docs/architecture/group-assistant-harness.md §5.9): add a group in a few lines. Worked out here, from what the Leader
// filled in and an existing group taken as the template: the new Session's ids and directory, the team change, the group's registration, and
// the seven steps with who takes each. Pure: the route reads the facts and writes the plan.
import { posix } from "node:path";
import { planUuid } from "@evoloop/adapter-postgres/group-add";
import type { MessageGroup, MessageGroupAudience } from "@evoloop/contracts/message-groups";
import { teamSchema, type Team } from "@evoloop/contracts/team-spec";
import { z } from "zod";

/** As core checks a group's connection and conversation ids: refused here, before a Session is opened, not at registration after it. */
const sourceKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/, "letters, digits and _ . : @ -, starting with a letter or digit, at most 128");
const shortName = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/, "a short name: lower-case letters, digits and -, starting with a letter");
/**
 * What the Leader fills in. Owners are labels only: their WeChat sender identifiers go into the private configuration, never into evoLoop.
 * The template is a group on the roster (`like`) or a group assistant's Session (`likeSession`), for groups not registered yet. `session`: the
 * group already has its assistant's Session; nothing is opened, the group is registered against it and the rest looked at.
 */
export const groupAddInputSchema = z.strictObject({
  like: z.uuid().optional(),
  likeSession: z.uuid().optional(),
  session: z.uuid().optional(),
  shortName: shortName.optional(),
  conversationId: sourceKey,
  label: z.string().trim().min(1).max(200),
  conversationKind: z.enum(["group", "private"]).default("group"),
  audience: z.enum(["agency", "customer", "internal"]).optional(),
  ownerActorId: z.string().trim().min(1).max(240).optional(),
  ownerLabels: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  replyLimitMinutes: z.number().int().min(1).max(1440).optional(),
  provider: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).optional(),
  connectionId: sourceKey.optional(),
  wake: z.enum(["doorbell", "connector"]).optional(),
  /** The identity that reports this group's health (its doorbell or connector). Omitted: the template group's; with no template group it must be given. */
  reporter: z.string().trim().min(1).max(240).optional(),
  /** The member the assistant turns to: a team member's name. Omitted: the member who writes the plan (the Leader). */
  superior: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/).optional(),
  member: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/).optional(),
  cwd: z.string().min(2).max(1024).regex(/^\//).optional(),
}).refine(v => !!(v.like || v.likeSession || v.session), "Name the template: --like GROUP, --like-session SESSION, or --session for a group whose Session exists")
  .refine(v => !(v.like && v.likeSession), "Use --like or --like-session, not both")
  .refine(v => !(v.session && v.cwd), "--cwd is for a new Session; an existing one keeps its own");
export type GroupAddInput = z.infer<typeof groupAddInputSchema>;

export interface TemplateSession { roleId: string; cwd: string; authorizationScope: string; model: string | null; reasoningEffort: string | null }
export interface GroupAddFacts {
  projectId: string; planId: string; creator: string;
  roster: MessageGroup[];
  /** The template's Session: the template group's, `likeSession`, or the existing `session` itself. */
  templateSessionId: string; templateSession: TemplateSession;
  /** With `session`: that Session as it is (it must exist). */
  existingSession: (TemplateSession & { state: string }) | null;
  team: { version: number; spec: Team | null } | null;
  /** The group harness's identity in this project, when it has one: it may reach the new assistant like the template's. */
  harnessActorId: string | null;
}
/** What was worked out, stored with the plan and shown as it is. */
export interface WorkedOutPlan {
  groupId: string; sessionId: string; existingSession: boolean; memberName: string; assistantActorId: string;
  superior: { name: string; actorId: string }; cwd: string; cwdBase: string | null;
  templateGroupId: string | null; templateSessionId: string;
  session: { roleId: string; cwd: string; authorizationScope: string; model: string | null; reasoningEffort: string | null };
  group: { groupId: string; provider: string; connectionId: string; conversationId: string; wake: "doorbell" | "connector"; label: string; audience: MessageGroupAudience;
    ownerActorId: string; sessionId: string; conversationKind: "group" | "private"; state: "trial"; reporterActorId: string; replyLimitMinutes: number;
    connectionLabel: string | null; trialUntil: null };
  /** Null: the Session's member is in the team already; nothing to change there. `lines`: the change in words (teamLines). */
  team: { expectedVersion: number; spec: Team; lines: string[]; change: Omit<TeamChange, "spec"> } | null;
  /** The team member whose Role and identity the new member takes (null when the Session was a member already). */
  templateMember: string | null;
  ownerLabels: string[]; templateLabel: string; notes: string[];
}

/** A reason the plan cannot be written; nothing is written. */
export class GroupAddRefused extends Error {
  constructor(readonly code: "GROUP_ADD_REFUSED", message: string) { super(message); }
}
const refuse = (message: string): never => { throw new GroupAddRefused("GROUP_ADD_REFUSED", message); };

/** The new Session's directory: the template's parent plus the short name, or the one given; always inside the template's parent. */
export function plannedCwd(templateCwd: string, short: string, given?: string): { cwd: string; base: string } {
  const base = posix.dirname(posix.normalize(templateCwd));
  const cwd = given ? posix.normalize(given) : posix.join(base, short);
  const inside = posix.relative(base, cwd);
  if (!inside || inside.startsWith("..") || posix.isAbsolute(inside) || cwd !== cwd.replace(/\/+$/, ""))
    refuse(`新会话的目录要在模板会话目录的上一级 ${base} 里（${cwd} 不在）`);
  return { cwd, base };
}

/** What the team change gives the new member, in words the owner reads: whom it may reach and how, who may reach it. */
export interface TeamChange {
  spec: Team;
  /** Channels it may send on: joined (it was added to a channel the template sends on) or added (a new message-only one to its superior). */
  reaches: Array<{ to: string; steer: boolean; start: boolean; how: "joined" | "added" }>;
  /** Who may send to it: copied from the template's, or added (its superior, the harness). */
  reachedBy: Array<{ from: string[]; steer: boolean; start: boolean; how: "copied" | "added" }>;
  routes: Array<{ from: string; to: string; via: string }>;
  /** Rights the shared identity did not have before (granted by identity, so every Session of that identity gets them). */
  identityGains: string[];
}

/**
 * The team with the new member added as the template member is: the same Role and identity, its own Session; each route and channel the
 * template has, the new member has too; and, if not already so, a message-only channel to its superior and from its superior and the harness.
 * Never more than that: a channel to the superior that also steers or starts is not joined, a new message-only one is made instead.
 */
export function teamWithMember(spec: Team, template: Team["members"][number], added: { name: string; sessionId: string }, superior: Team["members"][number],
  harnessActorId: string | null): TeamChange {
  type Channel = NonNullable<Team["channels"]>[number];
  type Direct = Extract<Channel, { to: string }>;
  const member = { name: added.name, roleId: template.roleId, actorId: template.actorId, sessionId: added.sessionId };
  const actorOf = (name: string) => spec.members.find(m => m.name === name)?.actorId ?? name;
  const routes = [...spec.routes], copiedRoutes: TeamChange["routes"] = [];
  for (const route of spec.routes) {
    if (route.from === template.name) { routes.push({ ...route, from: added.name }); copiedRoutes.push({ ...route, from: added.name }); }
    if (route.to === template.name) { routes.push({ ...route, to: added.name }); copiedRoutes.push({ ...route, to: added.name }); }
  }
  const reaches: TeamChange["reaches"] = [], reachedBy: TeamChange["reachedBy"] = [], identityGains: string[] = [];
  const kept: Channel[] = [], copies: Channel[] = [];
  for (const channel of spec.channels ?? []) {
    if ("between" in channel) { kept.push(channel.between.includes(template.name) ? { ...channel, between: [...channel.between, added.name] } : channel); continue; }
    if (channel.from.includes(template.name)) {
      kept.push({ ...channel, from: [...channel.from, added.name] });
      reaches.push({ to: channel.to, steer: channel.steer, start: channel.start, how: "joined" });
    } else kept.push(channel);
    if (channel.to === template.name) {
      copies.push({ ...channel, to: added.name });
      reachedBy.push({ from: channel.from, steer: channel.steer, start: channel.start, how: "copied" });
    }
  }
  const fixed: Channel[] = [...kept, ...copies];
  const direct = (c: Channel): c is Direct => !("between" in c);
  // By name or by identity: the template's identity, shared, may already reach the superior on its own.
  const reachesBy = (channels: Channel[], to: string, names: string[], actor: string) =>
    channels.some(c => direct(c) && c.to === to && c.from.some(f => names.includes(f) || f === actor || actorOf(f) === actor));
  if (!reachesBy(fixed, superior.name, [added.name, template.name], template.actorId)) {
    fixed.push({ from: [added.name], to: superior.name, steer: false, start: false });
    reaches.push({ to: superior.name, steer: false, start: false, how: "added" });
    if (!reachesBy(spec.channels ?? [], superior.name, [template.name], template.actorId))
      identityGains.push(`给 ${superior.name} 发消息（身份 ${template.actorId} 原来没有这条）`);
  }
  if (!reachesBy(fixed, added.name, [superior.name], superior.actorId)) {
    fixed.push({ from: [superior.actorId], to: added.name, steer: false, start: false });
    reachedBy.push({ from: [superior.name], steer: false, start: false, how: "added" });
  }
  if (harnessActorId && harnessActorId !== template.actorId && !reachesBy(fixed, added.name, [], harnessActorId)) {
    fixed.push({ from: [harnessActorId], to: added.name, steer: false, start: false });
    reachedBy.push({ from: [`群助手 harness（${harnessActorId}）`], steer: false, start: false, how: "added" });
  }
  const next = { ...spec, members: [...spec.members, member], routes, ...(fixed.length ? { channels: fixed } : {}) };
  const parsed = teamSchema.safeParse(next);
  if (!parsed.success) refuse(`加上新成员以后团队配置不成立：${parsed.error.issues.slice(0, 3).map(i => `${i.path.join(".")}: ${i.message}`).join("；")}`);
  return { spec: parsed.data!, reaches, reachedBy, routes: copiedRoutes, identityGains };
}

/**
 * Whether the team now has everything the plan added for this member: the member on its Session, and each planned route and channel that
 * names it, with at least the planned senders and exactly the planned rights. A member alone, without its channels, is not done.
 */
export function teamHasPlanned(current: Team | null, planned: Team, name: string, sessionId: string): boolean {
  if (!current?.members.some(m => m.name === name && m.sessionId === sessionId)) return false;
  const routesDone = planned.routes.filter(r => r.from === name || r.to === name)
    .every(r => current.routes.some(c => c.from === r.from && c.to === r.to && c.via === r.via));
  const channelsDone = (planned.channels ?? []).every(c => {
    if ("between" in c) return !c.between.includes(name) || (current.channels ?? []).some(k => "between" in k && k.within === c.within && c.between.every(n => k.between.includes(n)));
    if (c.to !== name && !c.from.includes(name)) return true;
    return (current.channels ?? []).some(k => !("between" in k) && k.to === c.to && k.steer === c.steer && k.start === c.start && c.from.every(f => k.from.includes(f)));
  });
  return routesDone && channelsDone;
}

/** One channel's rights in words. */
const rights = (c: { steer: boolean; start: boolean }) => ["发消息", ...(c.steer ? ["打断正在跑的一轮"] : []), ...(c.start ? ["开一轮"] : [])].join("、");
/** The team change, line by line, as the plan shows it and the owner reads it. */
export function teamLines(memberName: string, template: string, change: Pick<TeamChange, "reaches" | "reachedBy" | "routes" | "identityGains">): string[] {
  return [
    ...change.reaches.map(r => r.how === "joined" ? `${memberName} 能找 ${r.to}（${rights(r)}；并进 ${template} 原来那条通道）` : `${memberName} 能找 ${r.to}（只能发消息；新建一条）`),
    ...change.reachedBy.map(r => `${r.from.join("、")} 能找 ${memberName}（${rights(r)}；${r.how === "copied" ? `照 ${template} 抄的` : "新建一条"}）`),
    ...change.routes.map(r => `路线 ${r.from}→${r.to}（${r.via}，照 ${template} 抄的）`),
    change.identityGains.length ? `共用身份的其他群助手会跟着多出：${change.identityGains.join("；")}` : `共用身份的其他群助手不会多出权限`,
  ];
}

/** Work out the plan. Refused, with the reason, when the group is already on the roster, the template is not usable, or names clash. */
export function workOutPlan(input: GroupAddInput, facts: GroupAddFacts): WorkedOutPlan {
  const template = input.like ? facts.roster.find(g => g.id === input.like) ?? refuse("模板群不在群名册上（或已退役）：换一个在岗的群，或用 --like-session 指一个群助手会话")
    : facts.roster.find(g => g.sessionId === facts.templateSessionId) ?? null;
  const notes: string[] = [];
  if (!template) notes.push(`模板会话 ${facts.templateSessionId} 的群自己还没登记：群的连接、叫醒方式、服务谁、报健康的身份都照填的来，不替它登记`);
  const existing = input.session ?? null;
  if (existing && !facts.existingSession) refuse(`会话 ${existing} 不在这个项目里`);
  const provider = input.provider ?? template?.provider ?? refuse("模板群还没登记：用 --provider 写明是哪个软件（比如 wechat）");
  const connectionId = input.connectionId ?? template?.connectionId ?? refuse("模板群还没登记：用 --connection 写明连接");
  const audience = input.audience ?? template?.audience ?? refuse("模板群还没登记：用 --audience 写明服务谁（agency、customer、internal）");
  const reporter = input.reporter ?? template?.reporterActorId ?? refuse("写明这个群由谁报健康：--reporter <门铃或连接器的身份>（模板群没有可照抄的；门铃一个群一个进程时，各用各的身份也可能，不猜）");
  const taken = facts.roster.find(g => g.provider === provider && g.connectionId === connectionId && g.conversationId === input.conversationId);
  if (taken) refuse(`这个会话号已经在群名册上：「${taken.label}」（${taken.id}）`);
  const sameLabel = facts.roster.find(g => g.label === input.label);
  if (sameLabel) notes.push(`名册上已经有一个叫「${input.label}」的群（${sameLabel.id}），确认不是同一个`);
  const spec = facts.team?.spec ?? refuse("项目还没有团队配置：先把模板的群助手配进团队");
  const sessionId = existing ?? planUuid(facts.projectId, facts.planId, "session"), groupId = planUuid(facts.projectId, facts.planId, "group");
  if (existing) {
    const serving = facts.roster.find(g => g.sessionId === existing);
    if (serving) refuse(`会话 ${existing} 已经在服务群「${serving.label}」：一个会话只服务一个群`);
  }
  const superior = input.superior ? spec.members.find(m => m.name === input.superior) ?? refuse(`团队里没有成员 ${input.superior}`)
    : spec.members.find(m => m.actorId === facts.creator && m.sessionId) ?? refuse("写清单的身份不是团队里绑了会话的成员：用 --superior 指定群助手出事时找谁（团队成员名）");
  if (!superior.sessionId) refuse(`上级 ${superior.name} 没有绑会话，群助手找不到它：换一个绑了会话的成员`);
  const inTeam = existing ? spec.members.find(m => m.sessionId === existing) : undefined;
  let team: WorkedOutPlan["team"] = null, memberName: string, assistantActorId: string, templateMemberName: string | null = null;
  if (inTeam) {
    memberName = inTeam.name; assistantActorId = inTeam.actorId;
    notes.push(`会话 ${existing} 已经是团队成员 ${inTeam.name}，团队不用改`);
  } else {
    const templateMember = spec.members.find(m => m.sessionId === facts.templateSessionId)
      ?? refuse(existing && facts.templateSessionId === existing ? `会话 ${existing} 不在团队里：用 --like 或 --like-session 指一个配进团队的群助手当模板`
        : `模板会话 ${facts.templateSessionId} 不在团队里：换一个配进团队的群助手当模板`);
    memberName = input.member ?? (input.shortName ? `group-${input.shortName}` : refuse("用 --short 或 --member 给新成员起名"));
    if (spec.members.some(m => m.name === memberName)) refuse(`团队里已经有成员 ${memberName}：换一个 --short 或 --member`);
    assistantActorId = templateMember.actorId;
    const changed = teamWithMember(spec, templateMember, { name: memberName, sessionId }, superior, facts.harnessActorId);
    const { spec: changedSpec, ...change } = changed;
    team = { expectedVersion: facts.team!.version, spec: changedSpec, lines: teamLines(memberName, templateMember.name, change), change };
    templateMemberName = templateMember.name;
  }
  const placed = existing ? { cwd: facts.existingSession!.cwd, base: null }
    : plannedCwd(facts.templateSession.cwd, input.shortName ?? refuse("新会话要一个短名：--short（用来起目录名）"), input.cwd);
  return {
    groupId, sessionId, existingSession: !!existing, memberName, assistantActorId, superior: { name: superior.name, actorId: superior.actorId },
    cwd: placed.cwd, cwdBase: placed.base, templateGroupId: template?.id ?? null, templateSessionId: facts.templateSessionId,
    session: existing ? { roleId: facts.existingSession!.roleId, cwd: facts.existingSession!.cwd, authorizationScope: facts.existingSession!.authorizationScope,
      model: facts.existingSession!.model, reasoningEffort: facts.existingSession!.reasoningEffort } : { ...facts.templateSession, cwd: placed.cwd },
    group: { groupId, provider, connectionId, conversationId: input.conversationId, wake: input.wake ?? template?.wake ?? "doorbell", label: input.label,
      audience, ownerActorId: input.ownerActorId ?? template?.ownerActorId ?? facts.creator, sessionId, conversationKind: input.conversationKind,
      state: "trial", reporterActorId: reporter, replyLimitMinutes: input.replyLimitMinutes ?? template?.replyLimitMinutes ?? 10,
      connectionLabel: template && connectionId === template.connectionId ? template.connectionLabel : null, trialUntil: null },
    team, templateMember: templateMemberName, ownerLabels: input.ownerLabels, templateLabel: template ? `「${template.label}」` : `群助手会话 ${facts.templateSessionId}（它的群还没登记）`, notes,
  };
}

/** What the owner is asked, in plain words: what evoLoop will do once they agree, with which identity and rights, and what stays with people. */
export function approvalQuestion(plan: WorkedOutPlan, creator: string): string {
  const session = plan.session, g = plan.group;
  const profile = `职责 ${session.roleId}，身份 ${plan.assistantActorId}${plan.templateMember ? `（和 ${plan.templateMember} 共用）` : ""}，模型 ${session.model ?? "默认"}，思考档位 ${session.reasoningEffort ?? "默认"}，目录 ${plan.cwd}`;
  const steps = [
    plan.existingSession ? `用这个群现有的群助手会话 ${plan.sessionId}，不开新会话（${profile}）。`
      : `开一个新的群助手会话 ${plan.sessionId}（${profile}）。开会话会用模型额度。`,
    `把这个群登记到群名册（${g.provider}，连接 ${g.connectionId}，会话号 ${g.conversationId}），先是试用（trial）；由 ${g.reporterActorId} 报健康，本群负责人 ${g.ownerActorId}，群助手出事找 ${plan.superior.name}。`,
    plan.team ? [`团队里加成员 ${plan.memberName}，职责和身份照 ${plan.templateMember}：`, ...plan.team.lines.map(line => `   - ${line}`)].join("\n")
      : `团队不用改：这个会话已经是成员 ${plan.memberName}。`,
  ];
  return [
    `${creator} 想照${plan.templateLabel}的样子加一个群「${g.label}」。你同意以后，系统做这几件事：`,
    ...steps.map((step, i) => `${i + 1}. ${step}`),
    `另外几件要改实例上的私有配置（${plan.existingSession ? "" : "运行时授权和目录、"}身份和签名、群助手配置、门铃），清单里写好了要加的几行，照着做，不再另问。`,
    `群助手正式开始干预（act）会另外问你。群从试用改成正式由统筹决定。`,
  ].join("\n");
}
export const APPROVE = "同意照这份做", DECLINE = "先不加";
