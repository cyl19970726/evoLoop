/** One squad by itself (canvas board 57): who in it may write to whom, and whom its things go to first. By what the team file says, and never by what was said today. */
import { seatsOf, type TeamFile } from "./heard";
import type { TeamMember } from "./team";

type Squad = TeamFile["squads"][number];
/** Somebody outside the squad: one of the team by the name in the file, a whole other squad that is reached alike, or this person. */
export type Outside = { kind: "one"; name: string } | { kind: "squad"; name: string } | { kind: "you" };
/** `at`: whom of the squad it is with, by name. `way`: "out" when only the squad's may write, "in" when only the other may. `always`: not only inside a Task they share. */
export interface Line { who: Outside; at: string[]; way: "both" | "in" | "out"; always: boolean }
/** Of the squad's own: those who may all write to one another, or one who may write to another and not be written to. */
export type Among = { between: string[]; always: boolean } | { from: string; to: string };
export interface Reach { among: Among[]; outside: Line[] }

/** The squad's own by name, its leader first. The one all report to stands above, wherever it is written down. */
export function peopleOf(squad: Squad, members: readonly TeamMember[], file: TeamFile): string[] {
  const seats = seatsOf(members, file); return [...new Set([...squad.lead ? [squad.lead] : [], ...squad.members])].filter(name => !seats.get(name)?.lead);
}

const YOU = "\0you";
export function reachOf(squad: Squad, members: readonly TeamMember[], file: TeamFile, /** This person's identity. */ me: string): Reach {
  const own = new Set(peopleOf(squad, members, file)), may = new Map<string, boolean>(), key = (from: string, to: string) => `${from}\0\0${to}`;
  const allow = (from: string, to: string, always: boolean) => { if (from !== to) may.set(key(from, to), always || may.get(key(from, to)) === true); };
  const among: Among[] = [];
  for (const line of file.lines) {
    if ("between" in line) {
      for (const from of line.between) for (const to of line.between) allow(from, to, line.always);
      const here = line.between.filter(name => own.has(name)); if (here.length > 1) among.push({ between: here, always: line.always });
    } else for (const actor of line.from) {
      // The service's own notices are nobody who writes. A sender that is neither of the team nor this person has no name to show.
      for (const from of actor === me ? [YOU] : actor === file.sender ? [] : file.members.filter(one => one.actorId === actor).map(one => one.name)) { allow(from, line.to, true); if (own.has(from) && own.has(line.to) && from !== line.to) among.push({ from, to: line.to }); }
    }
  }
  const within = (one: Among, other: Among) => "between" in other && ("between" in one ? one.between.every(name => other.between.includes(name)) && (other.always || !one.always) : other.always && other.between.includes(one.from) && other.between.includes(one.to));
  const parties = [...new Set([...file.lines.flatMap(line => "between" in line ? line.between : [line.to, ...file.members.filter(one => line.from.includes(one.actorId)).map(one => one.name)]), ...file.members.map(one => one.name), YOU])].filter(name => !own.has(name));
  const lines = (party: string): Omit<Line, "who">[] => {
    const alike = new Map<string, Omit<Line, "who">>();
    for (const name of own) {
      const out = may.get(key(name, party)), back = may.get(key(party, name)); if (out === undefined && back === undefined) continue;
      const line = { way: out === undefined ? "in" as const : back === undefined ? "out" as const : "both" as const, always: out === true || back === true }, of = `${line.way}${line.always}`;
      const found = alike.get(of); if (found) found.at.push(name); else alike.set(of, { at: [name], ...line });
    }
    return [...alike.values()];
  };
  const reached = new Map(parties.map(name => [name, lines(name)] as const).filter(([, all]) => all.length > 0)), said = (name: string) => JSON.stringify(reached.get(name) ?? null);
  // A squad all of whom are reached alike is said as one.
  const whole = new Map(file.squads.filter(other => other.name !== squad.name).flatMap(other => { const people = peopleOf(other, members, file); return people.length > 1 && reached.has(people[0]!) && people.every(name => said(name) === said(people[0]!)) ? people.map(name => [name, other.name] as const) : []; }));
  const seats = seatsOf(members, file), order = new Map(file.members.map((one, n) => [one.name, n])), rank = (name: string) => name === YOU ? -2 : seats.get(name)?.lead ? -1 : order.get(name) ?? order.size, seen = new Set<string>();
  return {
    among: among.filter((one, n) => !among.some((other, m) => m !== n && within(one, other) && (m < n || !within(other, one)))),
    outside: [...reached].sort(([a], [b]) => rank(a) - rank(b)).flatMap(([name, all]) => {
      const together = whole.get(name); if (together) { if (seen.has(together)) return []; seen.add(together); }
      const who: Outside = name === YOU ? { kind: "you" } : together ? { kind: "squad", name: together } : { kind: "one", name }; return all.map(line => ({ who, ...line }));
    }),
  };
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
