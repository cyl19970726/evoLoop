// A project's applied team.yml, once it carries `channels` or `notices`, decides that project's message grants,
// steering grants, result-notice target and Role actors instead of the private integrations file. Projects without
// them keep the file. The private switches (`enabled`, poll intervals, packets) stay in the file: they are the
// instance's, not a team's.
import type { Pool } from "pg";
import { readTeam, teamChannels, type Team } from "@evoloop/contracts/team-spec";

export interface TeamComposition {
  projectId: string;
  team: Team;
  /** The members' Sessions that exist now: where a grant points (cwd) and as which Role. */
  sessions: ReadonlyMap<string, { cwd: string; roleId: string }>;
}
export type CompositionSource = "team" | "private";
/** `roleActors`: per Role of the team's members, where its resident-queue actor comes from. */
export interface CompositionReport { projectId: string; messages: CompositionSource; notices: CompositionSource; roleActors: Record<string, CompositionSource> }

interface MessageGrant { projectId: string; sessionId: string; senderActorId: string; receiverActorId: string; receiverRoleId: string; cwd: string;
  maxTurns?: number | undefined; enabled: boolean; senderKind: "local" | "hub"; senderClass?: "user" | "service" | undefined }
interface ComposableConfig {
  sessionMessages?: { grants: MessageGrant[] } | undefined;
  directInputs?: { grants: Array<{ projectId: string; sessionId: string; senderActorId: string; canSteer: boolean; canStart: boolean }> } | undefined;
  leaderResultNotices?: { targets: Array<{ projectId: string; sessionId: string; receiverRoleId: string; receiverActorId: string; senderActorId: string;
    level?: "all" | "immediate" | undefined }> } | undefined;
  residentQueue?: { roleActors: Array<{ projectId: string; roleId: string; actorId: string }> } | undefined;
  flowCheckSenders: Array<{ projectId: string; sender: string }>;
}
/** Per project with team channels: the actor pairs ("sender\nreceiver") that may message inside a shared Task. None for a project whose team cannot be read. */
export type TaskChannels = ReadonlyMap<string, ReadonlySet<string>>;

const composes = (team: Team) => !!team.channels || !!team.notices;

/**
 * The Roles whose resident-queue actor the team decides: a Role held by one member identity, or the `primary` member of
 * a Role several identities share. Any other shared Role is left to the private file.
 */
export function teamRoleActors(team: Team): Map<string, string> {
  const byRole = new Map<string, Set<string>>();
  for (const m of team.members) byRole.set(m.roleId, (byRole.get(m.roleId) ?? new Set()).add(m.actorId));
  const decided = new Map<string, string>();
  for (const [roleId, actors] of byRole) {
    const primary = team.members.find(m => m.roleId === roleId && m.primary)?.actorId;
    if (primary) decided.set(roleId, primary);
    else if (actors.size === 1) decided.set(roleId, [...actors][0]!);
  }
  return decided;
}

/** Which source each project's message grants, notice target and Role actors come from. */
export function compositionReport(teams: readonly TeamComposition[]): CompositionReport[] {
  return teams.filter(t => composes(t.team)).map(t => ({ projectId: t.projectId,
    messages: t.team.channels ? "team" : "private", notices: t.team.notices ? "team" : "private",
    roleActors: Object.fromEntries([...new Set(t.team.members.map(m => m.roleId))].map(roleId =>
      [roleId, teamRoleActors(t.team).has(roleId) ? "team" as const : "private" as const])) }));
}

/**
 * @param unreadable the projects whose team this version cannot read. Their private entries stand, as in a project without a team; what the
 * team narrowed is not known, so inside a shared Task no pair of members is let through, instead of every one.
 */
export function composeTeams<C extends ComposableConfig>(config: C, teams: readonly TeamComposition[],
  unreadable: ReadonlySet<string> = new Set()): C & { teamTaskChannels: TaskChannels; teamGrants: ReadonlySet<string> } {
  const taskChannels = new Map([...unreadable].map(projectId => [projectId, new Set<string>()])), teamGrants = new Set<string>();
  let messages = config.sessionMessages?.grants, inputs = config.directInputs?.grants;
  let targets = config.leaderResultNotices?.targets, roleActors = config.residentQueue?.roleActors;
  for (const { projectId, team, sessions } of teams.filter(t => composes(t.team))) {
    const byName = new Map(team.members.map(m => [m.name, m]));
    const actorOf = (sender: string) => byName.get(sender)?.actorId ?? sender;
    const sessionOf = (memberName: string) => {
      const member = byName.get(memberName);
      const session = member?.sessionId ? sessions.get(member.sessionId) : undefined;
      return member && session ? { member, sessionId: member.sessionId!, ...session } : null;
    };
    if (team.channels) {
      const grants = new Map<string, MessageGrant>();
      const grant = (sender: string, to: string) => {
        const target = sessionOf(to);
        if (!target || sender === target.member.actorId) return;
        grants.set(target.sessionId + "\n" + sender, { projectId, sessionId: target.sessionId, senderActorId: sender,
          receiverActorId: target.member.actorId, receiverRoleId: target.roleId, cwd: target.cwd, enabled: true, senderKind: "local" });
      };
      const pairs = new Set<string>();
      const steering: NonNullable<ComposableConfig["directInputs"]>["grants"] = [];
      for (const c of teamChannels(team)) {
        if ("between" in c) {
          for (const a of c.between) for (const b of c.between) if (a !== b) {
            pairs.add(actorOf(a) + "\n" + actorOf(b));
            if (c.within === "project") grant(actorOf(a), b);
          }
        } else {
          for (const f of c.from) {
            grant(actorOf(f), c.to);
            const target = sessionOf(c.to);
            if (target && (c.steer || c.start))
              steering.push({ projectId, sessionId: target.sessionId, senderActorId: actorOf(f), canSteer: c.steer, canStart: c.start });
          }
        }
      }
      // The Flow check sender reaches every member's Session: it is how a check item arrives.
      const flowSender = config.flowCheckSenders.find(s => s.projectId === projectId)?.sender;
      if (flowSender) for (const m of team.members) grant(flowSender, m.name);
      taskChannels.set(projectId, pairs); teamGrants.add(projectId);
      if (messages) messages = [...messages.filter(g => g.projectId !== projectId), ...grants.values()];
      if (inputs) inputs = [...inputs.filter(g => g.projectId !== projectId), ...steering];
    }
    if (team.notices && targets) {
      const target = sessionOf(team.notices.to);
      targets = [...targets.filter(t => t.projectId !== projectId), ...(target ? [{ projectId, sessionId: target.sessionId,
        receiverRoleId: target.roleId, receiverActorId: target.member.actorId, senderActorId: team.notices.sender, level: team.notices.level }] : [])];
    }
    if (roleActors) {
      // Only the Roles the team decides are replaced; a shared Role without a primary member keeps its private entry.
      const decided = teamRoleActors(team);
      roleActors = [...roleActors.filter(r => r.projectId !== projectId || !decided.has(r.roleId)),
        ...[...decided].map(([roleId, actorId]) => ({ projectId, roleId, actorId }))];
    }
  }
  return {
    ...config,
    ...(config.sessionMessages && messages ? { sessionMessages: { ...config.sessionMessages, grants: messages } } : {}),
    ...(config.directInputs && inputs ? { directInputs: { ...config.directInputs, grants: inputs } } : {}),
    ...(config.leaderResultNotices && targets ? { leaderResultNotices: { ...config.leaderResultNotices, targets } } : {}),
    ...(config.residentQueue && roleActors ? { residentQueue: { ...config.residentQueue, roleActors } } : {}),
    teamTaskChannels: taskChannels,
    /** The projects whose message grants stand in the team, not in the private file. */
    teamGrants,
  };
}

/** A project whose latest team revision this version cannot read: it falls back to the private file, which must be said, not done quietly. */
export interface UnreadableTeam { projectId: string; version: number; part: string }

/** The latest team revision of every project and its members' Sessions, read in one go for the coordinator's snapshot. */
export async function readTeamCompositions(pool: Pool, unreadable?: UnreadableTeam[]): Promise<TeamComposition[]> {
  const teams = await pool.query<{ project_id: string; version: number; spec: unknown }>(`SELECT DISTINCT ON (project_id) project_id, version, spec FROM team_revision
    ORDER BY project_id, version DESC`);
  const out: TeamComposition[] = [];
  for (const row of teams.rows) {
    const read = readTeam(row.spec), team = read.spec;
    if (read.unreadable) unreadable?.push({ projectId: row.project_id, version: row.version, part: read.unreadable });
    if (!team || !composes(team)) continue;
    const ids = team.members.flatMap(m => m.sessionId ? [m.sessionId] : []);
    const sessions = await pool.query<{ session_id: string; cwd: string; role_id: string }>(`SELECT session_id, cwd, role_id FROM runtime_session
      WHERE project_id=$1 AND session_id=ANY($2::uuid[]) AND state NOT IN ('closed','closing')`, [row.project_id, ids]);
    out.push({ projectId: row.project_id, team,
      sessions: new Map(sessions.rows.map(s => [s.session_id, { cwd: s.cwd, roleId: s.role_id }])) });
  }
  return out;
}
