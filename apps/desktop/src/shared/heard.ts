/** Who said how much to whom today, and how far up it went (canvas board 83): what stayed among themselves, what went to the lead, what came to this person. */
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { TeamRevision } from "@evoloop/contracts/team";
import type { SchedEvent } from "@evoloop/contracts/work-board";
import type { TeamDay } from "./team-day";
import type { TeamMember } from "./team";

/** One message, by the identity it was sent with and the Session it was sent to. Its words are not in the events. */
export interface DaySaid { id: string; at: string; from: string; sessionId: string }

/** The messages after some more events. One is told of as it is sent, with who sent it; what becomes of it later is told without. */
export function withSaid(said: readonly DaySaid[], events: readonly SchedEvent[]): DaySaid[] {
  const all = [...said], known = new Set(all.map(one => one.id));
  for (const { kind, at, from, sessionId, subject } of events) {
    if (kind !== "message.queued" || subject.kind !== "message" || !from || !sessionId || known.has(subject.id)) continue;
    known.add(subject.id); all.push({ id: subject.id, at, from, sessionId });
  }
  return all;
}

/** What is written of the team: who signs with which identity, and who belongs together. */
export interface TeamFile {
  members: Array<{ name: string; roleId: string; actorId: string; sessionId: string | null }>;
  /** The identity the service's own notices are sent with. */
  sender: string | null;
  squads: Array<{ name: string; title: string; lead: string | null; members: string[] }>;
}

/** Of what the service has written; null: nothing was ever written of the team, or it was cleared. */
export const teamFileOf = (written: Pick<TeamRevision, "spec"> | null): TeamFile => ({
  members: (written?.spec?.members ?? []).map(({ name, roleId, actorId, sessionId }) => ({ name, roleId, actorId, sessionId: sessionId ?? null })), sender: written?.spec?.notices?.sender ?? null,
  squads: (written?.spec?.squads ?? []).map(({ name, title, lead, members }) => ({ name, title: title ?? name, lead: lead ?? null, members })),
});

const most = 200;
/** What a message begins with, without the marks it is written with. */
export function firstLine(content: string): string {
  const line = content.split("\n").map(one => one.replace(/^[\s>#*+-]+|^\s*\d+[.)、]\s+/g, "").replace(/\*\*|`/g, "").trim()).find(one => /[\p{L}\p{N}]/u.test(one)) ?? "";
  return line.length > most ? `${line.slice(0, most)}…` : line;
}

/** `null`: said to this person. */
export interface Heard { id: string; at: string; from: string; to: string | null; /** What was asked of this person, and whether it still waits for them. The words of a message are read by its id. */ asked?: { words: string; state: "open" | "answered" | "expired" } }
export interface HeardRow { id: string; /** Null: one agent of its own, and `id` is `TeamMember.id`. */ squad: string | null; own: number; others: number; lead: number; you: number; /** Of `you`: those that still wait. */ waits: number }
export interface HeardToday { rows: HeardRow[]; /** Newest first. */ all: Heard[]; /** Messages whose sender or receiver cannot be told: in no row. */ untold: number }

/** Which of the list one that is written down is: the only one of the role, else the one whose Session is named. */
const seatIn = (members: readonly TeamMember[], { roleId, sessionId }: TeamFile["members"][number]): TeamMember | undefined => {
  const own = members.filter(member => member.roleId === roleId);
  return own.length === 1 ? own[0] : own.find(member => sessionId && member.sessionIds.includes(sessionId));
};
/** By name of the file, who that is of the list. Not by what they sign with: several may sign alike, and belong together all the same. */
export const seatsOf = (members: readonly TeamMember[], file: TeamFile): Map<string, TeamMember> =>
  new Map(file.members.flatMap(one => { const seat = seatIn(members, one); return seat ? [[one.name, seat] as const] : []; }));
/** The squad of each, by `TeamMember.id`. The one all of them report to stands above, wherever it is written down. */
export function squadOf(members: readonly TeamMember[], file: TeamFile): Map<string, string> {
  const seats = seatsOf(members, file), of = new Map<string, string>();
  for (const squad of file.squads) for (const name of [...squad.lead ? [squad.lead] : [], ...squad.members]) { const seat = seats.get(name); if (seat && !seat.lead && !of.has(seat.id)) of.set(seat.id, squad.name); }
  return of;
}

/** Which of the team signs with an identity. One that several sign with is nobody's, for it cannot be told whose words they were. */
export function signers(members: readonly TeamMember[], file: TeamFile): Map<string, string> {
  const found = new Map<string, Set<string | null>>();
  for (const one of file.members) (found.get(one.actorId) ?? found.set(one.actorId, new Set()).get(one.actorId)!).add(seatIn(members, one)?.id ?? null);
  return new Map([...found].flatMap(([actorId, ids]) => { const [id] = ids; return ids.size === 1 && id ? [[actorId, id] as const] : []; }));
}

export function heardToday({ day, members, file, decisions, me, since }: { day: Pick<TeamDay, "owners"> & { said: readonly DaySaid[] }; members: readonly TeamMember[]; file: TeamFile;
  decisions: Pick<DecisionsForMe, "items" | "recentlyAnswered" | "recentlyExpired"> | null; /** This person's identity. */ me: string; /** When the day began. */ since: string }): HeardToday {
  const signs = signers(members, file), lead = members.find(member => member.lead)?.id ?? null, here = new Set(members.map(member => member.id));
  const at = (sessionId: string) => { const id = day.owners[sessionId] ?? members.find(member => member.sessionIds.includes(sessionId))?.id ?? null; return id && here.has(id) ? id : null; };
  const all: Heard[] = []; let untold = 0;
  for (const { id, at: when, from, sessionId } of day.said) {
    // What this person says, and what the service sends by itself, is not one of them speaking.
    if (from === me || from === file.sender) continue;
    const by = signs.get(from), to = at(sessionId);
    if (!by || !to) untold += 1; else if (by !== to) all.push({ id, at: when, from: by, to });
  }
  // One that was closed says when it was asked only by a newer service; without that it cannot be told of which day it is.
  const asked = [...(decisions?.items ?? []).map(({ at, id, title, proposedBy, ...rest }) => ({ id, title, proposedBy, at: at as string | undefined, state: "open" as const, sessionId: "sessionId" in rest ? rest.sessionId ?? null : null })),
    ...[...decisions?.recentlyAnswered ?? [], ...decisions?.recentlyExpired ?? []].map(({ askedAt, id, title, proposedBy, state, sessionId }) => ({ id, title, proposedBy, at: askedAt, state, sessionId }))];
  for (const { id, title, proposedBy, at: when, state, sessionId } of asked) {
    if (!when || Date.parse(when) < Date.parse(since)) continue;
    // The Session that asked tells whose it was better than an identity several may sign with.
    const by = (sessionId ? at(sessionId) : null) ?? signs.get(proposedBy);
    if (by) all.push({ id, at: when, from: by, to: null, asked: { words: title, state } });
  }
  const of = squadOf(members, file), rows = new Map<string, HeardRow>(), row = (id: string, squad: string | null) => rows.get(id) ?? rows.set(id, { id, squad, own: 0, others: 0, lead: 0, you: 0, waits: 0 }).get(id)!;
  for (const squad of file.squads) row(`squad:${squad.name}`, squad.title);
  // Kept in the order of the list; one that said nothing has no line of its own.
  const order = new Map(members.map((member, n) => [member.id, n])), alone = [...new Set(all.map(one => one.from))].filter(id => id !== lead && !of.has(id)).sort((a, b) => order.get(a)! - order.get(b)!);
  for (const id of alone) row(id, null);
  for (const { from, to, asked } of all) {
    if (from === lead) continue;
    const mine = of.get(from), counted = mine ? row(`squad:${mine}`, null) : row(from, null);
    if (to === null) { counted.you += 1; if (asked?.state === "open") counted.waits += 1; } else if (to === lead) counted.lead += 1; else if (mine && of.get(to) === mine) counted.own += 1; else counted.others += 1;
  }
  return { rows: [...rows.values()], all: all.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)), untold };
}
