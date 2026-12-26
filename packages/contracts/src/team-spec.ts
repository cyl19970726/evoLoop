import { z } from "zod";
import { DomainError } from "./ports.js";
import { flowDurationSchema } from "./flow.js";

// The team manifest (`team.yml`): who is on the team and who may reach whom. Its own module so the workbench's first
// load, which imports ./team.ts for the dispatch and handoff commands, does not carry it (see ./manifests.ts).
const id = z.uuid();
const name = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const actor = z.string().trim().min(1).max(240);
const reason = z.string().trim().min(1).max(4000);
const base = { projectId: id, operationId: id };
/**
 * `primary`: for a Role several members share, the member whose identity is the Role's resident-queue actor. A Role
 * with one member identity needs no mark; a shared Role without one keeps the private `residentQueue.roleActors` entry.
 */
const member = z.strictObject({ name, roleId: id, actorId: actor, sessionId: id.optional(), primary: z.boolean().optional() });
const via = z.enum(["direct", "task", "deny"]);
const route = z.strictObject({ from: name, to: name, via });
const roleRoute = z.strictObject({ fromRoleId: id, toRoleId: id, via });
/**
 * Who may message whom directly (DEC-045 messages and steering). Replaces the private `sessionMessages.grants` and
 * `directInputs.grants` of the project once present.
 * - `between` + `within: task`: these members message each other only inside a Task both take part in;
 *   `within: project`: at any time (an explicit grant each way).
 * - `from` + `to`: each sender (a member name, or an identity that is not a member, such as the owner) may message the
 *   `to` member's Session at any time; `steer` adds interrupting its running turn, `start` starting a turn on it.
 */
const channel = z.union([
  z.strictObject({ between: z.array(name).min(2).max(50), within: z.enum(["task", "project"]) }),
  z.strictObject({ from: z.array(actor).min(1).max(50), to: name, steer: z.boolean().default(false), start: z.boolean().default(false) }),
]);
/**
 * Who receives the project's result-notice packets, sent by which identity, and which: `all` (immediate notices at
 * once, digest notices batched) or `immediate` (only immediate notices; the rest stay for the daily summary).
 * Replaces the private `leaderResultNotices.targets` entry of the project once present.
 */
const notices = z.strictObject({ to: name, sender: actor, level: z.enum(["all", "immediate"]).default("all") });

/** What a squad's leader may decide, for the squad's own Tasks only: start and hand out, send back, close what was tried. */
export const squadRights = ["assign", "rework", "close"] as const;
export type SquadRight = (typeof squadRights)[number];
/**
 * A squad: members that belong together, and who leads them (`squads`, not groups: a group is a chat group everywhere else here).
 * - Without `lead` it only says who belongs together: no line, no right and no notice changes.
 * - With `lead`: the squad's notices go to the leader first, who decides what `decides` lists (all three when left out);
 *   `up` says when the project's coordinator (`notices.to`) hears of it. The leader need not be listed in `members`.
 * What is left out is filled in where it is used (squadDecides, squadUp), not here: the stored revision stays as it was written.
 */
const squad = z.strictObject({ name, title: z.string().trim().min(1).max(30).optional(), lead: name.optional(), members: z.array(name).min(1).max(50),
  decides: z.array(z.enum(squadRights)).max(3).optional(),
  up: z.strictObject({ stuck: flowDurationSchema.optional(), again: z.union([flowDurationSchema, z.literal("daily")]).optional(),
    done: z.enum(["now", "daily"]).optional() }).optional() });

/** Names distinguish two instances of the same Role. No wildcard, transitive or reverse grants. */
export const teamSchema = z.strictObject({
  members: z.array(member).min(1).max(200), routes: z.array(route).max(2000),
  roleRoutes: z.array(roleRoute).max(2000).optional(),
  channels: z.array(channel).max(200).optional(),
  notices: notices.optional(),
  squads: z.array(squad).min(1).max(50).optional(),
}).superRefine(({ members, routes, roleRoutes, channels, notices, squads }, ctx) => {
  const names = new Set(members.map(m => m.name));
  for (const key of ["name", "sessionId"] as const) {
    const values = members.map(m => m[key]).filter(v => v !== undefined);
    if (new Set(values).size !== values.length)
      ctx.addIssue({ code: "custom", path: ["members"], message: "Duplicate " + key });
  }
  // One identity may sign for several seats of one Role (two check Sessions, say): each such member is its own seat,
  // so each needs its own Session. Any other repeat of an identity is a mistake.
  const byActor = new Map<string, z.infer<typeof member>[]>();
  for (const m of members) byActor.set(m.actorId, [...byActor.get(m.actorId) ?? [], m]);
  for (const [actorId, seats] of byActor) if (seats.length > 1 &&
      (new Set(seats.map(m => m.roleId)).size > 1 || seats.some(m => !m.sessionId)))
    ctx.addIssue({ code: "custom", path: ["members"], message: `Identity ${actorId} is on several members: give them one Role and a Session each` });
  const roles = new Set(members.map(m => m.roleId));
  const primaries = members.filter(m => m.primary).map(m => m.roleId);
  if (new Set(primaries).size !== primaries.length)
    ctx.addIssue({ code: "custom", path: ["members"], message: "Mark at most one primary member per Role" });
  const pairs = new Set<string>();
  roleRoutes?.forEach(({ fromRoleId, toRoleId }, i) => {
    const key = fromRoleId + ":" + toRoleId;
    if (!roles.has(fromRoleId) || !roles.has(toRoleId) || pairs.has(key))
      ctx.addIssue({ code: "custom", path: ["roleRoutes", i], message: "Use registered Role IDs and one rule per direction" });
    pairs.add(key);
  });
  const seen = new Set<string>();
  routes.forEach(({ from, to }, i) => {
    const key = from + ":" + to;
    if (from === to || !names.has(from) || !names.has(to) || seen.has(key))
      ctx.addIssue({ code: "custom", path: ["routes", i], message: "Use two different registered names and one rule per direction" });
    seen.add(key);
  });
  const byName = new Map(members.map(m => [m.name, m]));
  const bound = (memberName: string) => !!byName.get(memberName)?.sessionId;
  channels?.forEach((c, i) => {
    if ("between" in c) {
      if (c.between.some(n => !names.has(n)) || new Set(c.between).size !== c.between.length)
        ctx.addIssue({ code: "custom", path: ["channels", i, "between"], message: "Use distinct registered member names" });
    } else {
      if (!bound(c.to)) ctx.addIssue({ code: "custom", path: ["channels", i, "to"], message: "Use a member bound to a Session" });
      const target = byName.get(c.to)?.actorId;
      if (c.from.some(f => f === c.to || f === target) || new Set(c.from).size !== c.from.length)
        ctx.addIssue({ code: "custom", path: ["channels", i, "from"], message: "Use distinct senders other than the receiver" });
    }
  });
  if (notices && (!bound(notices.to) || byName.get(notices.to)?.actorId === notices.sender))
    ctx.addIssue({ code: "custom", path: ["notices"], message: "Send notices to a member bound to a Session, from another identity" });
  // Said in words a person can act on: the file is refused whole, so what is wrong has to be in the refusal.
  const wrong = (i: number, at: string | null, message: string) => ctx.addIssue({ code: "custom", path: ["squads", i, ...(at ? [at] : [])], message });
  const placed = new Map<string, string>(), called = new Set<string>();
  squads?.forEach((s, i) => {
    const label = squadLabel(s);
    if (called.has(s.name)) wrong(i, "name", `有两个组都叫 ${s.name}`);
    if (s.title && called.has(s.title)) wrong(i, "title", `有两个组都叫「${s.title}」`);
    called.add(s.name); if (s.title) called.add(s.title);
    if (new Set(s.members).size !== s.members.length) wrong(i, "members", `${label}里有人写了两遍`);
    for (const who of squadPeople(s)) {
      const at = who === s.lead ? "lead" : "members", other = placed.get(who);
      if (!names.has(who)) wrong(i, at, `${label}的 ${who} 不是团队成员：先写进上面的 members`);
      if (other !== undefined) wrong(i, at, `${who} 已经在${other}里了：一个人只在一个组`);
      placed.set(who, label);
    }
    if (s.lead === undefined) {
      if (s.decides || s.up) wrong(i, s.decides ? "decides" : "up", `${label}没有组长，不能写 decides 和 up`);
      return;
    }
    const lead = byName.get(s.lead);
    if (!notices || !channels) wrong(i, "lead", `${label}有组长，要先写 ${[...(notices ? [] : ["notices"]), ...(channels ? [] : ["channels"])].join(" 和 ")}`);
    if (!lead) return;
    if (!lead.sessionId) wrong(i, "lead", `组长 ${s.lead} 没有绑会话，收不到通知`);
    if (members.some(m => m !== lead && m.actorId === lead.actorId)) wrong(i, "lead", `组长 ${s.lead} 和别的成员共用一个身份，那几个成员也会跟着能定：给组长单独一个身份`);
    if (notices && s.lead === notices.to) wrong(i, "lead", `${s.lead} 是统筹（notices.to），不能又当组长`);
    if (notices && lead.actorId === notices.sender) wrong(i, "lead", `组长 ${s.lead} 就是发通知的那个身份，自己发不给自己`);
  });
});
export type Team = z.infer<typeof teamSchema>;
export type Member = Team["members"][number];
export type Squad = z.infer<typeof squad>;
export type Channel = z.infer<typeof channel>;

/** The squad's name as a person reads it. */
export function squadLabel(s: { name: string; title?: string | undefined }): string { return s.title ? `「${s.title}」` : `组 ${s.name} `; }
/** Everyone in the squad, its leader first; a leader also listed in `members` is one person. */
export function squadPeople(s: { lead?: string | undefined; members: readonly string[] }): string[] {
  return [...new Set([...(s.lead === undefined ? [] : [s.lead]), ...s.members])];
}
/** What the squad's leader may decide; nobody decides anything in a squad without one. */
export const squadDecides = (s: Squad): readonly SquadRight[] => s.lead === undefined ? [] : s.decides ?? squadRights;
/** When the coordinator hears of what the leader has; null without a leader: everything goes to the coordinator as it does without squads. */
export const squadUp = (s: Squad) => s.lead === undefined ? null : { stuck: s.up?.stuck ?? "1h", again: s.up?.again ?? "daily", done: s.up?.done ?? "daily" };

/**
 * The lines the squads bring, as the channels they stand for, so every reader of `channels` treats both alike. Messages only, never steering:
 * the leader and each member at any time; members of one squad inside a shared Task; the coordinator and the leaders among themselves at any
 * time; the notice sender to each leader. A squad without a leader brings none.
 */
export function squadChannels(team: Pick<Team, "squads" | "notices">): Channel[] {
  const led = (team.squads ?? []).flatMap(s => s.lead === undefined ? [] : [{ lead: s.lead, members: s.members.filter(m => m !== s.lead) }]);
  if (!led.length) return [];
  const heads = [...new Set([...(team.notices ? [team.notices.to] : []), ...led.map(s => s.lead)])];
  return [
    ...led.flatMap(({ lead, members }): Channel[] => [
      ...members.map((m): Channel => ({ between: [lead, m], within: "project" })),
      ...(members.length > 1 ? [{ between: members, within: "task" } satisfies Channel] : []),
      ...(team.notices ? [{ from: [team.notices.sender], to: lead, steer: false, start: false } satisfies Channel] : []),
    ]),
    ...(heads.length > 1 ? [{ between: heads, within: "project" } satisfies Channel] : []),
  ];
}
/** Every line of the team: the ones written in `channels` and the ones its squads bring. */
export const teamChannels = (team: Pick<Team, "channels" | "squads" | "notices">): Channel[] => [...team.channels ?? [], ...squadChannels(team)];

/**
 * Why this team cannot be applied yet, or null. A leader without the notices that reach it first would be told nothing while the file says
 * otherwise, so a squad with a leader is checked and planned but not stored until those notices are there.
 */
export function squadsTooEarly(team: Pick<Team, "squads"> | null): string | null {
  const led = (team?.squads ?? []).filter(s => s.lead !== undefined);
  return led.length ? `有组长的组现在只能检查、看计划，还写不进去：通知还不会先到组长（${led.map(s => s.name).join("、")}）。没有组长的组可以写` : null;
}

/** Where a stored text departs from what this version knows: the first three places, never what stands there. */
export const unreadableParts = (error: z.ZodError): string => [...new Set(error.issues.flatMap(i =>
  i.code === "unrecognized_keys" ? i.keys.map(key => [...i.path, key].join(".")) : [i.path.join(".") || "整份"]))].slice(0, 3).join("、");
/**
 * A stored revision as this version reads it. A newer version may have written a section this one does not know: then `unreadable` says which,
 * and `spec` is null. That is not a cleared team (`spec` null, `unreadable` null) and must never be taken for one.
 */
export function readTeam(stored: unknown): { spec: Team | null; unreadable: string | null } {
  if (stored === null) return { spec: null, unreadable: null };
  const parsed = teamSchema.safeParse(stored);
  if (parsed.success) return { spec: parsed.data, unreadable: null };
  return { spec: null, unreadable: unreadableParts(parsed.error) };
}
/** The refusal for a team whose current revision this version cannot read. */
export const teamUnreadable = (version: number, where: string) => new DomainError("TEAM_UNREADABLE",
  `团队设置现在是第 ${version} 版，这个程序读不懂其中的 ${where}，多半是更新的版本写的。装回写它的那个版本，或者照现在这个版本认得的写法重写一版团队文件，用 team apply 写进去（expectedVersion 填 ${version}）。`);

/** Written from `team.yml`; parsed through `manifestCommandSchema`, not the shared `commandSchema` (see ./manifests.ts). */
export const teamConfigureCommandSchema = z.strictObject({ ...base, type: z.literal("team.configure"),
  expectedVersion: z.number().int().nonnegative(), spec: teamSchema.nullable(), reason });
export type TeamConfigureCommand = z.infer<typeof teamConfigureCommandSchema>;
