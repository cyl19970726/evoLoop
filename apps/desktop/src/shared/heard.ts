/** Who said how much to whom today, and how far up it went (canvas board 83): what stayed among themselves, what went to the lead, what came to this person. */
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { SquadRight } from "@evoloop/contracts/team-spec";
import type { SchedEvent } from "@evoloop/contracts/work-board";
import type { TeamDay } from "./team-day";
import type { TeamMember } from "./team";

/** One message, by the identity it was sent with and the Session it was sent to. Its words are not in the events. `inserted`: put into what the other was at, where its words are kept with the Turn and not by its id. */
export interface DaySaid { id: string; at: string; from: string; sessionId: string; inserted?: true }

/**
 * The messages after some more events. One is told of as it is sent, with who sent it, whether it waits its turn or goes straight in; what becomes of it
 * later is told without. One that is taken back while it waits was not said: what is sent on to another Session, or said now after all, has an id of its own.
 */
export function withSaid(said: readonly DaySaid[], events: readonly SchedEvent[]): DaySaid[] {
  const all = new Map(said.map(one => [one.id, one]));
  for (const { kind, at, from, sessionId, subject, prior } of events) {
    if (kind === "message.cancelled" && prior === "queued") { all.delete(subject.id); continue; }
    const inserted = kind === "message.inserted", before = all.get(subject.id);
    if (!from || !sessionId || !(kind === "message.queued" && subject.kind === "message" || (inserted || kind === "message.started") && subject.kind === "input")) continue;
    // Refused there, it is kept as one that waits, under the same id.
    if (!before || before.inserted && !inserted) all.set(subject.id, { id: subject.id, at: before?.at ?? at, from, sessionId, ...inserted && { inserted } });
  }
  return [...all.values()];
}

/** What is written of the team: who signs with which identity, and who belongs together. */
export interface TeamFile {
  /** `primary`: of several of one role, the one whom the queue of that role goes to. */
  members: Array<{ name: string; roleId: string; actorId: string; sessionId: string | null; primary?: true }>;
  /** The identity the service's own notices are sent with. */
  sender: string | null;
  squads: Array<{ name: string; title: string; lead: string | null; members: string[]; /** What its leader may decide of its own Tasks. */ decides: SquadRight[]; /** When the one above hears of what the leader has; null: nobody leads it. */ up: { stuck: string; again: string; done: "now" | "daily" } | null }>;
  /** Who may write to whom, the lines a squad brings among them: by name, a sender by its name or by what it signs with. `always`: not only inside a Task they share. Null: nothing is written of it. */
  lines: Array<{ between: string[]; always: boolean } | { from: string[]; to: string }> | null;
  /** Whether what a squad is told goes to its leader first, as it does only while the notices travel in packets. Null: nobody leads one, or it was not read. */
  leadersHear: boolean | null;
}

const most = 200;
/** What a message begins with, without the marks it is written with. */
export function firstLine(content: string): string {
  const plain = (line: string) => line.trim().startsWith("```") ? "" : line.replace(/^[\s>#*+-]+|^\s*\d+[.)、]\s+/g, "").replace(/^\[[ xX]\]\s+/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*|`/g, "").trim();
  const line = content.split("\n").map(plain).find(one => /[\p{L}\p{N}]/u.test(one)) ?? "";
  return line.length > most ? `${line.slice(0, most)}…` : line;
}

/** `to` null: said to this person. `from` null: by one of those who sign alike, all of them of the squad `squad`, by its name in the file; which of them is not told. */
export type Heard = { id: string; at: string; to: string | null; /** Its words are not read by its id. */ inserted?: true; /** What was asked of this person, and whether it still waits for them. The words of a message are read by its id. */ asked?: { words: string; state: "open" | "answered" | "expired" } } & ({ from: string; squad?: undefined } | { from: null; squad: string });
export interface HeardRow { id: string; /** Null: one agent of its own, and `id` is `TeamMember.id`. */ squad: string | null; own: number; others: number; lead: number; you: number; /** Of `you`: those that still wait. */ waits: number }
export interface HeardToday { rows: HeardRow[]; /** Newest first. */ all: Heard[]; /** In no row and not among them: sent by or to somebody who is not of the team. */ outside: number; /** The same: signed with what several sign with who are not all of one squad. */ shared: number }

/**
 * Which of the list one that is written down is: of several of one role, the one whose Session is named; else the only one of the role. Another may be
 * written down under that role, who works in a Session of its own and signs otherwise: they have no line in the list, though their Session may be
 * among those of the one that has. That one is who the Session of the seat is written for, else whom the queue of the role goes to, else who signs with
 * its name. Where none of these tells, both are taken for it. With no seat, the Session it is talked to in is only the last one of the role that did
 * something: it may be the other's.
 */
const seatIn = (members: readonly TeamMember[], file: Pick<TeamFile, "members">, one: TeamFile["members"][number]): TeamMember | undefined => {
  const own = members.filter(member => member.roleId === one.roleId), [seat] = own;
  if (!seat || own.length > 1) return own.find(member => one.sessionId && member.sessionIds.includes(one.sessionId));
  const written = file.members.filter(each => each.roleId === one.roleId);
  const main = (seat.chat && "seatId" in seat.chat ? written.find(each => each.sessionId && each.sessionId === seat.sessionId) : undefined) ?? written.find(each => each.primary) ?? written.find(each => each.actorId === seat.name);
  return !main || main.actorId === one.actorId ? seat : undefined;
};
/**
 * The Sessions of those that are written down and have no line in the list, with what they sign with. Of a role with several seats it is not told: one that
 * no seat has may be the one a seat had before.
 */
export const apart = (members: readonly TeamMember[], file: TeamFile): Map<string, string> =>
  new Map(file.members.flatMap(one => one.sessionId && members.filter(member => member.roleId === one.roleId).length === 1 && !seatIn(members, file, one) ? [[one.sessionId, one.actorId] as const] : []));
/** By name of the file, who that is of the list. Not by what they sign with: several may sign alike, and belong together all the same. */
export const seatsOf = (members: readonly TeamMember[], file: TeamFile): Map<string, TeamMember> =>
  new Map(file.members.flatMap(one => { const seat = seatIn(members, file, one); return seat ? [[one.name, seat] as const] : []; }));
/** The squad of each, by `TeamMember.id`. The one all of them report to stands above, wherever it is written down. */
export function squadOf(members: readonly TeamMember[], file: TeamFile): Map<string, string> {
  const seats = seatsOf(members, file), of = new Map<string, string>();
  for (const squad of file.squads) for (const name of [...squad.lead ? [squad.lead] : [], ...squad.members]) { const seat = seats.get(name); if (seat && !seat.lead && !of.has(seat.id)) of.set(seat.id, squad.name); }
  return of;
}

/** Everybody who signs with an identity. Null among them: written down, and not in the list. */
function signing(members: readonly TeamMember[], file: Pick<TeamFile, "members">): Map<string, Set<string | null>> {
  const found = new Map<string, Set<string | null>>();
  for (const one of file.members) (found.get(one.actorId) ?? found.set(one.actorId, new Set()).get(one.actorId)!).add(seatIn(members, file, one)?.id ?? null);
  return found;
}
/** Of each identity written down, which of the team sign with it: none, where it is of a person or of one that is not in the list. */
export const signedBy = (members: readonly TeamMember[], file: Pick<TeamFile, "members">): Map<string, Set<string>> =>
  new Map([...signing(members, file)].map(([actorId, ids]) => [actorId, new Set([...ids].flatMap(id => id ? [id] : []))]));
const only = (ids: ReadonlySet<string | null> | undefined): string | null => ids?.size === 1 ? [...ids][0]! : null;
/** Which of the team signs with an identity. One that several sign with is nobody's, for it cannot be told whose words they were. */
export const signers = (members: readonly TeamMember[], file: TeamFile): Map<string, string> =>
  new Map([...signing(members, file)].flatMap(([actorId, ids]) => { const id = only(ids); return id ? [[actorId, id] as const] : []; }));

type Asking = Pick<DecisionsForMe, "items" | "sessionQuestions" | "recentlyAnswered" | "recentlyExpired">;
/** What came to this person: what waits for them now, and the requests that were closed since. Anything else that was answered the service keeps no record of.
 *  Asked in the middle of a Turn (`proposedBy: null`), the service names who began the Turn and not who asks: only the Session tells that. `began` is for one's own. */
const askedOf = (decisions: Asking | null) => !decisions ? [] : [
  ...decisions.items.map(({ at, id, title, proposedBy, ...rest }) => ({ id, title, proposedBy, at: at as string | undefined, state: "open" as const, sessionId: "sessionId" in rest ? rest.sessionId ?? null : null })),
  ...(decisions.sessionQuestions ?? []).filter(question => question.questions.length > 0).map(({ at, id, title, proposedBy: began, sessionId }) => ({ id, title, proposedBy: null, began, at: at as string | undefined, state: "open" as const, sessionId })),
  ...[...decisions.recentlyAnswered ?? [], ...decisions.recentlyExpired ?? []].map(({ askedAt, id, title, proposedBy, state, sessionId }) => ({ id, title, proposedBy, at: askedAt, state, sessionId }))];

export function heardToday({ day, members, file, decisions, me, since, mine }: { day: Pick<TeamDay, "owners"> & { said: readonly DaySaid[] }; members: readonly TeamMember[]; file: TeamFile;
  decisions: Asking | null; /** This person's identity. */ me: string; /** When the day began. */ since: string; /** The Sessions of this person's own. Absent or null: not read. */ mine?: ReadonlySet<string> | null }): HeardToday {
  const signs = signing(members, file), of = squadOf(members, file), unlisted = apart(members, file), lead = members.find(member => member.lead)?.id ?? null, here = new Set(members.map(member => member.id));
  // Whose a Session was when it was read may say less than the list does now: a seat it was given to since. Who only works under the role of another has
  // no line in the list, and their Session is among those of that other in both.
  const at = (sessionId: string) => { if (unlisted.has(sessionId)) return null; const id = day.owners[sessionId]; return id && here.has(id) ? id : members.find(member => member.sessionIds.includes(sessionId))?.id ?? null; };
  // Two that are written down and have one line in the list between them: what one says to the other looks like words to oneself.
  const seats = file.members.flatMap(one => seatIn(members, file, one)?.id ?? []), twice = new Set(seats.filter((id, n) => seats.indexOf(id) !== n));
  const all: Heard[] = []; let outside = 0, shared = 0;
  /** Not known by whom: because several sign so, or because it is nobody of the team. */
  const leftOut = (actorId: string) => { if ((signs.get(actorId)?.size ?? 0) > 1) shared += 1; else outside += 1; };
  /** Whose words those were: one's, or of several who sign alike and all belong to one squad, that squad's. */
  const whose = (actorId: string): { from: string } | { from: null; squad: string } | null => {
    const ids = signs.get(actorId), one = only(ids); if (one) return { from: one };
    const [squad, ...more] = new Set([...ids ?? []].map(id => id && of.get(id))); return squad && !more.length ? { from: null, squad } : null;
  };
  for (const { id, at: when, from, sessionId, inserted } of day.said) {
    // What this person says, and what is sent by the service's own identity for notices, is not one of them speaking.
    if (from === me || from === file.sender) continue;
    const by = whose(from), to = at(sessionId);
    if (!by) leftOut(from); else if (!to) outside += 1; else if (by.from !== to) all.push({ id, at: when, ...by, to, ...inserted && { inserted } }); else if (twice.has(to)) shared += 1;
  }
  for (const { id, title, proposedBy, at: when, state, sessionId, ...turn } of askedOf(decisions)) {
    // One that was closed says when it was asked only by a newer service; without that it cannot be told of which day it is.
    if (!when || Date.parse(when) < Date.parse(since) || proposedBy === me) continue;
    // The Session that asked tells whose it was better than an identity several may sign with. Where that is a Session of nobody here, one who has left the
    // team may still sign as they do: it is not said to be their squad's.
    const asker = sessionId ? at(sessionId) : null, signer = proposedBy === null ? null : whose(proposedBy), by = asker ? { from: asker } : sessionId && signer?.from === null ? null : signer;
    if (by) all.push({ id, at: when, ...by, to: null, asked: { words: title, state } }); else if (proposedBy !== null) leftOut(proposedBy);
    // What is asked in a Session of the person's own is no word of the team, whoever began the Turn. With the list of them not read, one the person began is taken for such.
    else if (mine ? !mine.has(sessionId!) : !("began" in turn) || turn.began !== me) outside += 1;
  }
  const rows = new Map<string, HeardRow>(), row = (id: string, squad: string | null) => rows.get(id) ?? rows.set(id, { id, squad, own: 0, others: 0, lead: 0, you: 0, waits: 0 }).get(id)!;
  for (const squad of file.squads) row(`squad:${squad.name}`, squad.title);
  // Kept in the order of the list; one that said nothing has no line of its own.
  const order = new Map(members.map((member, n) => [member.id, n])), alone = [...new Set(all.flatMap(one => one.from ?? []))].filter(id => id !== lead && !of.has(id)).sort((a, b) => order.get(a)! - order.get(b)!);
  for (const id of alone) row(id, null);
  for (const { from, squad, to, asked } of all) {
    // With nobody who leads, `lead` is null as well.
    if (from !== null && from === lead) continue;
    const mine = from === null ? squad : of.get(from), counted = row(mine ? `squad:${mine}` : from!, null);
    if (to === null) { counted.you += 1; if (asked?.state === "open") counted.waits += 1; } else if (to === lead) counted.lead += 1; else if (mine && of.get(to) === mine) counted.own += 1; else counted.others += 1;
  }
  return { rows: [...rows.values()], all: all.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)), outside, shared };
}

/** Whether a team file is in force: one always names somebody. Without it nobody is known by what they sign with, and that is no word of who belongs to the team. */
export const hasTeamFile = (file: Pick<TeamFile, "members">): boolean => file.members.length > 0;

/** What was said today and is in no line, and why. Null: nothing. */
export const leftOutWords = ({ outside, shared }: Pick<HeardToday, "outside" | "shared">): string | null =>
  [outside && `${outside} 条，发的或收的不在团队里`, shared && `${shared} 条，几个人共用一个身份，分不出是谁`].filter(Boolean).join("；") || null;
