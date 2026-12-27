/**
 * Who of the team can do what (canvas board 64), put together from what the service has: what each role was really tried at (`roleTrials`), which
 * skills were given to it and whether they are there (`roleSkills`), and what it says it needs (`roleSettings`). An agent's own word is in none of them.
 * A skill is had or not; nobody tries one yet, so it is never said that an agent can do it.
 */
import type { Capability, CapabilityTrial } from "@evoloop/contracts/capabilities";
import { capabilityName } from "@evoloop/contracts/capability-names";
import type { TeamSkillsView } from "@evoloop/contracts/role-skills";
import { triedOf } from "./person";
import type { TeamMember } from "./team";

/** Null: could not be read. */
export interface RoleFacts {
  trials: ReadonlyArray<Pick<CapabilityTrial, "provider" | "model" | "results">> | null;
  skills: Pick<TeamSkillsView["items"][number], "missing"> & { skills: ReadonlyArray<{ name: string; description: string | null }> } | null;
  /** What it needs, as its settings say; none where none is written. */
  needs: readonly Capability[] | null;
}

/** `missing`: needed and not there. `cannot`: tried, and it did not come out; nobody said it is needed. `untried`: it has the skill, or needs to be able to, and nobody has seen it do it. */
export type Mark = "can" | "missing" | "cannot" | "untried";
export interface Cell { mark: Mark; at?: string; /** Why not, in the service's words. */ why?: string }
export type Kind = "general" | "skill";
export interface Column { key: string; name: string; kind: Kind; about: string | null; /** How many were seen to do it. Null: not known of all, or nobody was tried at it, which is not that nobody can. */ can: number | null }
/** Which of the five that are tried a column is; null for a skill. */
export const generalOf = (key: string): Capability | null => key.startsWith("general:") ? key.slice("general:".length) as Capability : null;
export interface AbilityRow { id: string; /** One for each column. */ cells: Array<Cell | null>; unread: Kind[]; /** What it needs and has not. Null: it does not say what it needs, or that is not all known. */ lacks: string[] | null }

export function abilitiesOf(members: ReadonlyArray<Pick<TeamMember, "id" | "roleId" | "runtime">>, factsOf: (roleId: string) => RoleFacts): { columns: Column[]; rows: AbilityRow[] } {
  const each = members.map(member => {
    const facts = factsOf(member.roleId), { needs, skills } = facts, cells = new Map<string, Cell>();
    if (facts.trials) {
      for (const { capability, can, at, reason } of triedOf(facts.trials, member.runtime))
        cells.set(`general:${capability}`, can ? { mark: "can", at } : { mark: needs?.includes(capability) ? "missing" : "cannot", at, ...reason && { why: reason } });
      for (const capability of needs ?? []) if (capability in capabilityName && !cells.has(`general:${capability}`)) cells.set(`general:${capability}`, { mark: "untried" });
    }
    if (skills) {
      for (const { name } of skills.skills) cells.set(`skill:${name}`, { mark: "untried" });
      for (const name of skills.missing) if (!cells.has(`skill:${name}`)) cells.set(`skill:${name}`, { mark: "missing" });
    }
    return { id: member.id, facts, cells };
  });

  const about = new Map(each.flatMap(({ facts }) => (facts.skills?.skills ?? []).map(skill => [skill.name, skill.description] as const)).reverse().sort((a, b) => Number(!!a[1]) - Number(!!b[1])));
  const had = (key: string) => each.filter(({ cells }) => cells.get(key)?.mark === "untried").length;
  const names = [...new Set(each.flatMap(({ cells }) => [...cells.keys()]).filter(key => key.startsWith("skill:")))].map(key => key.slice("skill:".length))
    .sort((a, b) => had(`skill:${b}`) - had(`skill:${a}`) || a.localeCompare(b));
  const whole = each.every(({ facts }) => facts.trials);
  const columns: Column[] = [
    ...(Object.keys(capabilityName) as Capability[]).map(capability => `general:${capability}`).filter(key => each.some(({ cells }) => cells.has(key)))
      .map((key): Column => ({ key, name: capabilityName[key.slice("general:".length) as Capability], kind: "general", about: null, can: whole && each.some(({ cells }) => cells.get(key)?.at) ? each.filter(({ cells }) => cells.get(key)?.mark === "can").length : null })),
    ...names.map((name): Column => ({ key: `skill:${name}`, name, kind: "skill", about: about.get(name) ?? null, can: null })),
  ];
  return { columns, rows: each.map(({ id, facts, cells }) => {
    const missing = columns.filter(({ key }) => cells.get(key)?.mark === "missing").map(({ name }) => name), { needs } = facts;
    return { id, cells: columns.map(({ key }) => cells.get(key) ?? null), unread: [...facts.trials ? [] : ["general" as const], ...facts.skills ? [] : ["skill" as const]],
      // That it lacks nothing is said only of one that says what it needs, and was seen to do all of it.
      lacks: missing.length ? missing : needs?.length && facts.trials && facts.skills && needs.every(capability => cells.get(`general:${capability}`)?.mark === "can") ? [] : null };
  }) };
}
