/**
 * Who of the team can do what (canvas board 64), put together from what the service has: what each role was really tried at (`roleTrials`), which
 * skills were given to it and whether they are there (`roleSkills`), and what it says it needs (`roleSettings`). An agent's own word is in none of them.
 * That one can is told with the day it was seen to. That one cannot is said of now, so only while the service itself still holds it (`roleStanding`).
 * A skill is had or not; nobody tries one yet, so it is never said that an agent can do it.
 */
import type { Capability, CapabilityTrial } from "@evoloop/contracts/capabilities";
import { capabilityName } from "@evoloop/contracts/capability-names";
import type { SkillSource, TeamSkillsView } from "@evoloop/contracts/role-skills";
import { sameRuntime, triedOf, type Tried } from "./person";
import type { TeamMember } from "./team";

/**
 * What the service would run a role on now, and what it holds that it cannot do there. It lets go of that by itself: when the role is set up
 * otherwise, with another version of the engine or of the service, and after a while of what an engine answered wrongly (`until`).
 */
export interface RoleStanding extends NonNullable<TeamMember["runtime"]> { lacks: Array<{ capability: Capability; until: string | null }> }

/** Null: could not be read. */
export interface RoleFacts {
  trials: ReadonlyArray<Pick<CapabilityTrial, "provider" | "model" | "results">> | null;
  skills: Pick<TeamSkillsView["items"][number], "missing"> & { skills: ReadonlyArray<{ name: string; description: string | null }>;
    /** Every skill its settings name. Absent: an older service, which does not tell those it is not to use, nor those that may not be there. */
    mentioned?: ReadonlyArray<{ name: string; /** Null: its settings do not say from where. */ source: SkillSource | null; state: "there" | "missing" | "unsure" | "off" }> } | null | /** This service has no word on them. */ undefined;
  /** What it needs, as its settings say; none where none is written. */
  needs: readonly Capability[] | null;
  /** Read only where `asksStanding`. */
  standing: RoleStanding | null;
}
export type Trials = NonNullable<RoleFacts["trials"]>;

/** Whether the table hangs on what the service holds of a role now: something did not come out, or nothing here says what it runs on. */
export const asksStanding = (member: Pick<TeamMember, "runtime">, trials: Trials | null): boolean =>
  !!trials?.length && (!member.runtime || triedOf(trials, member.runtime).some(({ can }) => !can));

/**
 * What came out of what it was tried at, with what it runs on now, and of what did not (`can` false) whether the service holds that `still`; undefined:
 * not known. Null: it was tried, and nobody knows whether with what it runs on.
 */
export function judgedOf(member: Pick<TeamMember, "runtime">, trials: Trials, standing: RoleStanding | null, now: number): Array<Tried & { still: boolean | undefined }> | null {
  const runs = member.runtime ?? standing ?? undefined, held = standing && runs && sameRuntime(standing, runs) ? standing.lacks : undefined;
  return trials.length && !runs ? null : triedOf(trials, runs).map(one => ({ ...one, still: held?.some(({ capability, until }) => capability === one.capability && (!until || Date.parse(until) > now)) }));
}

/**
 * `missing`: needed and not there. `cannot`: tried, and it did not come out; nobody said it is needed, or it is not known whether that still holds.
 * `untried`: it has the skill, or needs to be able to, and nobody has seen it do it. With a day (`at`): it did not come out then, which counts no more.
 * Of a skill only: `unsure`, given to it, and it cannot be told whether it is there; `off`, written down as not to be used, from wherever others were given it.
 */
export type Mark = "can" | "missing" | "cannot" | "untried" | "unsure" | "off";
export interface Cell { mark: Mark; at?: string; /** Why not, in the service's words. */ why?: string }
/** Of an `untried` one with a day. */
export const lapsedWords = (day: string) => `${day} 试过，不会，现在不算数了`;
/** Of a `missing` skill: there is none where this one looks for it, or it is where what it runs on does not read. */
export const lostWords = "找不到它的文件";
export type Kind = "general" | "skill";
export interface Column { key: string; name: string; kind: Kind; about: string | null; /** How many were seen to do it. Null: not known of all, or nobody was tried at it, which is not that nobody can. */ can: number | null }
/** Which of the five that are tried a column is; null for a skill. */
export const generalOf = (key: string): Capability | null => key.startsWith("general:") ? key.slice("general:".length) as Capability : null;
/** A straight single one is a quote only where it is no apostrophe. */
const quoted = "“[^”]*”|\"[^\"]*\"|「[^」]*」|『[^』]*』|‘[^’]*’|(?<![A-Za-z])'[^']*'(?![A-Za-z])", bracketed = "（[^）]*）|\\([^)]*\\)";
/** A sentence: what ends within quotes or brackets ends none, nor does a full stop within a name. */
const sentences = new RegExp(`(?:${quoted}|${bracketed}|[.!?](?!\\s)|[^。！？.!?\\r\\n])+[。！？.!?]?`, "gu");
/** What a skill says it is for, in one sentence: the first that is in Chinese, whatever one in another language has in quotes or brackets. Null: it has none. */
export function inChinese(about: string | null): string | null {
  const count = (words: string, what: RegExp) => words.replace(new RegExp(`${quoted}|${bracketed}`, "gu"), "").match(what)?.length ?? 0;
  const said = about?.match(sentences)?.find(words => count(words, /\p{Script=Han}/gu) > count(words, /[A-Za-z][\w-]*/g));
  return said?.trim().replace(/。$/u, "") ?? null;
}
export interface AbilityRow { id: string; /** One for each column. */ cells: Array<Cell | null>; unread: Kind[]; /** What it needs and has not. Null: it does not say what it needs, or that is not all known. */ lacks: string[] | null }

export function abilitiesOf(members: ReadonlyArray<Pick<TeamMember, "id" | "roleId" | "runtime">>, factsOf: (roleId: string) => RoleFacts, now: number): { columns: Column[]; rows: AbilityRow[] } {
  const each = members.map(member => {
    const given = factsOf(member.roleId), { needs, skills } = given, judged = given.trials && judgedOf(member, given.trials, given.standing, now), facts = { ...given, trials: judged && given.trials }, cells = new Map<string, Cell>();
    if (judged) {
      for (const { capability, can, at, reason, still } of judged)
        cells.set(`general:${capability}`, can ? { mark: "can", at } : still === false ? { mark: "untried", at } : { mark: still && needs?.includes(capability) ? "missing" : "cannot", at, ...reason && { why: reason } });
      for (const capability of needs ?? []) if (capability in capabilityName && !cells.has(`general:${capability}`)) cells.set(`general:${capability}`, { mark: "untried" });
    }
    if (skills) {
      for (const { name } of skills.skills) cells.set(`skill:${name}`, { mark: "untried" });
      for (const name of skills.missing) if (!cells.has(`skill:${name}`)) cells.set(`skill:${name}`, { mark: "missing", why: lostWords });
      for (const { name, state } of skills.mentioned ?? []) if (state === "unsure" && !cells.has(`skill:${name}`)) cells.set(`skill:${name}`, { mark: "unsure" });
    }
    return { id: member.id, facts, cells };
  });
  // The column of a skill is of all the places it was given from. One that is not to use it from one of them may use that of another, as what its work
  // directory has: nothing is said of that. One that nobody was given is no column. Named without a place and not found, it can only come with the engine.
  const from = new Map<string, Set<SkillSource>>();
  for (const { facts } of each) for (const { name, source, state } of facts.skills?.mentioned ?? []) if (state !== "off") from.set(name, new Set(from.get(name)).add(source ?? "builtin"));
  for (const { facts, cells } of each) for (const [name, places] of from) {
    const off = (facts.skills?.mentioned ?? []).filter(one => one.state === "off" && one.name === name).map(({ source }) => source);
    if (!cells.has(`skill:${name}`) && (off.includes(null) || [...places].every(place => off.includes(place)))) cells.set(`skill:${name}`, { mark: "off" });
  }

  const about = new Map(each.flatMap(({ facts }) => (facts.skills?.skills ?? []).map(skill => [skill.name, skill.description] as const)).reverse().sort((a, b) => Number(!!a[1]) - Number(!!b[1])));
  const had = (key: string) => each.filter(({ cells }) => cells.get(key)?.mark === "untried").length;
  const names = [...new Set(each.flatMap(({ cells }) => [...cells.keys()]).filter(key => key.startsWith("skill:")))].map(key => key.slice("skill:".length))
    .sort((a, b) => had(`skill:${b}`) - had(`skill:${a}`) || a.localeCompare(b));
  const whole = each.every(({ facts }) => facts.trials);
  const columns: Column[] = [
    ...(Object.keys(capabilityName) as Capability[]).map(capability => `general:${capability}`).filter(key => each.some(({ cells }) => cells.has(key)))
      .map((key): Column => ({ key, name: capabilityName[key.slice("general:".length) as Capability], kind: "general", about: null, can: whole && each.some(({ cells }) => ["can", "cannot", "missing"].includes(cells.get(key)?.mark ?? "")) ? each.filter(({ cells }) => cells.get(key)?.mark === "can").length : null })),
    ...names.map((name): Column => ({ key: `skill:${name}`, name, kind: "skill", about: about.get(name) ?? null, can: null })),
  ];
  return { columns, rows: each.map(({ id, facts, cells }) => {
    const missing = columns.filter(({ key }) => cells.get(key)?.mark === "missing").map(({ name }) => name), { needs } = facts;
    return { id, cells: columns.map(({ key }) => cells.get(key) ?? null), unread: [...facts.trials ? [] : ["general" as const], ...facts.skills === null ? ["skill" as const] : []],
      // That it lacks nothing is said only of one that says what it needs, and was seen to do all of it, with no skill given to it that may not be there.
      lacks: missing.length ? missing : needs?.length && facts.trials && facts.skills && ![...cells.values()].some(({ mark }) => mark === "unsure") && needs.every(capability => cells.get(`general:${capability}`)?.mark === "can") ? [] : null };
  }) };
}
