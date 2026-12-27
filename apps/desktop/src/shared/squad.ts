/** One squad by itself (canvas board 57): who in it may write to whom, and whom its things go to first. By what the team file says, and never by what was said today. */
import { seatsOf, type TeamFile } from "./heard";
import type { TeamMember } from "./team";

type Squad = TeamFile["squads"][number];
/** Somebody outside the squad: the one above, one of the team by the name in the file, or a whole other squad that is reached alike. */
export type Outside = { kind: "lead" } | { kind: "one"; name: string } | { kind: "squad"; name: string };
/** `both` ways, or only one: `out`, to the other from here; `in`, to here from the other. `always`: not only inside a Task they share. */
export interface Between { way: "both" | "in" | "out"; always: boolean }
/** `at`: whom of the squad it is with, by name. */
export interface Line extends Between { who: Outside; at: string[] }
/** Of the squad's own: its leader with others of it, all of some with one another, or one to another and not back. */
export type Among = { leader: string; at: string[] } & Between | { between: string[]; always: boolean } | { from: string; to: string };
export interface Reach { among: Among[]; outside: Line[] }

/** The squad's own by name, its leader first. The one all report to stands above, wherever it is written down. */
export function peopleOf(squad: Squad, members: readonly TeamMember[], file: TeamFile): string[] {
  const seats = seatsOf(members, file); return [...new Set([...squad.lead ? [squad.lead] : [], ...squad.members])].filter(name => !seats.get(name)?.lead);
}

/** As few as say it all, of those who are each joined with each. */
function circles(names: readonly string[], joined: (a: string, b: string) => boolean): string[][] {
  const found: string[][] = []; let left = names.flatMap((a, n) => names.slice(n + 1).filter(b => joined(a, b)).map(b => [a, b] as const));
  while (left.length) {
    const all = new Set<string>(left[0]); for (const name of names) if (!all.has(name) && [...all].every(one => joined(one, name))) all.add(name);
    found.push(names.filter(name => all.has(name))); left = left.filter(([a, b]) => !(all.has(a) && all.has(b)));
  }
  return found;
}

/**
 * Who may write to whom as the service lets them (`composeTeams`, `communicationRule`): it goes by what somebody signs with, so of two that sign alike
 * neither writes to the other and both may what one may; and the one above writes to everybody and everybody to it, with no line for that. A checker
 * and the author it checks speak inside their Task whatever is written, which no file tells. Null: nothing is written of it, and inside a Task anybody may.
 */
export function reachOf(squad: Squad, members: readonly TeamMember[], file: TeamFile): Reach | null {
  if (!file.lines) return null;
  const written = new Map(file.members.map(one => [one.name, one])), signs = (name: string) => written.get(name)?.actorId ?? name, key = (from: string, to: string) => `${from}\n${to}`;
  const always = new Set<string>(), task = new Set<string>();
  for (const line of file.lines) {
    if ("between" in line) { for (const from of line.between) for (const to of line.between) if (from !== to) { task.add(key(signs(from), signs(to))); if (line.always) always.add(key(signs(from), to)); } }
    else for (const from of line.from) always.add(key(signs(from), line.to));
  }
  const may = (from: string, to: string): "always" | "task" | null => signs(from) === signs(to) ? null
    : written.get(to)?.sessionId && always.has(key(signs(from), to)) ? "always" : task.has(key(signs(from), signs(to))) ? "task" : null;
  const between = (here: string, there: string): Between[] => {
    const out = may(here, there), back = may(there, here); if (out === "always" && back === "always") return [{ way: "both", always: true }];
    // At any time one way, and the other way only inside a Task: that is two things.
    return [...out === "always" ? [{ way: "out", always: true } as const] : back === "always" ? [{ way: "in", always: true } as const] : [], ...out && back ? [{ way: "both", always: false } as const] : []];
  };
  const alike = (names: readonly string[], of: (name: string) => Between[]): Array<{ at: string[] } & Between> => {
    const found = new Map<string, { at: string[] } & Between>();
    for (const name of names) for (const one of of(name)) { const same = found.get(`${one.way}${one.always}`); if (same) same.at.push(name); else found.set(`${one.way}${one.always}`, { at: [name], ...one }); }
    return [...found.values()];
  };

  const own = peopleOf(squad, members, file), leader = squad.lead && own.includes(squad.lead) ? squad.lead : null, others = own.filter(name => name !== leader);
  const is = (a: string, b: string, always: boolean) => between(a, b).some(one => one.way === "both" && one.always === always);
  const among: Among[] = [
    ...leader ? alike(others, name => between(leader, name)).map(line => ({ leader, ...line })) : [],
    ...[true, false].flatMap(always => circles(others, (a, b) => is(a, b, always)).map(names => ({ between: names, always }))),
    ...others.flatMap(from => others.filter(to => between(from, to).some(one => one.way === "out")).map(to => ({ from, to }))),
  ];

  const seats = seatsOf(members, file), above = members.find(member => member.lead), top = file.members.find(one => seats.get(one.name)?.lead);
  const reached = new Map(file.members.map(one => one.name).filter(name => !own.includes(name) && !seats.get(name)?.lead).map(name => [name, alike(own, here => between(here, name))] as const).filter(([, all]) => all.length > 0));
  // A squad all of whom are reached alike is said as one.
  const said = (name: string) => JSON.stringify(reached.get(name)), whole = new Map(file.squads.filter(other => other.name !== squad.name).flatMap(other => {
    const people = peopleOf(other, members, file); return people.length > 1 && people.every(name => reached.has(name) && said(name) === said(people[0]!)) ? people.map(name => [name, other.name] as const) : [];
  })), seen = new Set<string>(), aside = own.filter(name => !top || signs(name) !== top.actorId);
  return { among, outside: [
    ...above && aside.length ? [{ who: { kind: "lead" } as const, at: aside, way: "both" as const, always: true }] : [],
    ...[...reached].flatMap(([name, all]) => {
      const together = whole.get(name); if (together) { if (seen.has(together)) return []; seen.add(together); }
      const who: Outside = together ? { kind: "squad", name: together } : { kind: "one", name }; return all.map(line => ({ who, ...line }));
    }),
  ] };
}

/** `lead`, `above`, `you`: when each hears of it. Null: not by itself. */
export interface Rule { key: "work" | "stuck" | "again" | "raised" | "used" | "above" | "yours"; lead: string | null; above: string | null; you: string | null }
const span = (value: string) => value.endsWith("h") ? `${value.slice(0, -1)} 小时` : `${value.slice(0, -1)} 分钟`;
/** What the service does with a squad's notices (packages/core/src/squads.ts: `noticeClass`, `raiseNow`). Its 4 hours are written there and in no file. */
export const rulesOf = (up: NonNullable<Squad["up"]>): Rule[] => [
  { key: "work", lead: "马上", above: "4 小时没管", you: null },
  { key: "stuck", lead: "马上", above: `${span(up.stuck)}没管`, you: null },
  { key: "again", lead: "马上", above: `${up.again === "daily" ? "4 小时" : span(up.again)}没管`, you: null },
  { key: "raised", lead: "马上", above: "马上", you: null },
  { key: "used", lead: "马上", above: up.done === "now" ? "马上" : null, you: null },
  { key: "above", lead: null, above: "马上", you: null },
  { key: "yours", lead: null, above: "马上", you: "马上" },
];
