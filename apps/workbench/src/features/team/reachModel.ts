// 谁能给谁发消息 and who receives the result notices, as the applied team.yml says (packages/contracts team-spec). Pure: the page
// gives the names, this lines the channels up so that receivers with the same senders and the same rights share one row.
import type { Team } from "@evoloop/contracts/team-spec";

export interface ReachParty { label: string; sessionId: string | null }
export interface ReachRow { key: string; from: ReachParty[]; to: ReachParty[]; tags: string[] }

export interface ReachNames {
  /** A bound Session's own name; null when the directory did not give one. */
  session(sessionId: string): string | null;
  /** The duty's title; null when unknown. */
  duty(roleId: string): string | null;
  /** An identity that is no member (the owner, the doorbell). */
  actor(actorId: string): string;
}

export function reachRows(team: Team, names: ReachNames): ReachRow[] {
  const member = new Map(team.members.map(item => [item.name, item]));
  const party = (name: string): ReachParty => {
    const found = member.get(name);
    if (!found) return { label: names.actor(name), sessionId: null };
    return { label: (found.sessionId && names.session(found.sessionId)) || names.duty(found.roleId) || found.name, sessionId: found.sessionId ?? null };
  };
  /** A sender is a member's name or an identity; an identity several seats of one duty sign with is said once, with how many. */
  const sender = (from: string): ReachParty => {
    if (member.has(from)) return party(from);
    const seats = team.members.filter(item => item.actorId === from);
    if (seats.length === 1) return party(seats[0]!.name);
    if (seats.length > 1) return { label: `${names.duty(seats[0]!.roleId) ?? names.actor(from)} ×${seats.length}`, sessionId: null };
    return party(from);
  };
  const rows = new Map<string, ReachRow>();
  for (const channel of team.channels ?? []) {
    if ("between" in channel) {
      const parties = channel.between.map(party);
      const key = `between:${channel.within}:${channel.between.join(",")}`;
      rows.set(key, { key, from: parties, to: [], tags: ["互相", channel.within === "task" ? "只在同一任务里" : "随时"] });
      continue;
    }
    const tags = [...(channel.steer ? ["可插话"] : []), ...(channel.start ? ["可开一轮"] : [])];
    const key = `to:${[...channel.from].sort().join(",")}:${tags.join(",")}`;
    const row = rows.get(key) ?? { key, from: channel.from.map(sender), to: [], tags };
    row.to.push(party(channel.to));
    rows.set(key, row);
  }
  if (team.notices) rows.set("notices", { key: "notices", from: [sender(team.notices.sender)], to: [party(team.notices.to)],
    tags: ["结果通知", team.notices.level === "immediate" ? "只发紧急的" : "全部"] });
  return [...rows.values()];
}
