// How long somebody in a group waits for the first word of its assistant (docs/architecture/contracts.md, 改前改后的数). By the times alone; what was said is read
// only to tell whether it asks, and none of it goes into an answer.
import { setImmediate as aMoment } from "node:timers/promises";
import type { GroupTalk, NumbersWindow } from "@evoloop/adapter-postgres/numbers";
import { isQuestion } from "../group-harness/gate.js";

const MINUTE = 60_000;
/** Longer than this for the first word is slow; and what comes more than this after the last thing they said is no reply, but likely a notice. */
export const SLOW_MINUTES = 10, GAP_MINUTES = 60;
/** Our own people in a group: their sender identifiers, and what they are called. */
export type OwnPeople = ReadonlyMap<string, ReadonlyArray<{ senderId: string; label: string }>>;
/** A stretch: from the first thing the others said since the assistant last spoke, until it spoke. */
export interface Stretch {
  groupId: string; sessionId: string; at: string;
  /** Minutes until the first word: no less than the first and no more than the second, one and the same where it is known when it was sent. Without an end: one may have come, or none. null: none came. */
  waited: readonly [least: number, most: number] | null; turnId: string | null;
  /** One of ours began it. */
  ours: boolean;
  /** The assistant was in a Turn when the first thing was said. */
  busy: boolean;
}
export interface Waits { of: number; hit: number; unanswered: number; /** Of the others, how many may have been slow: only the Turn it was sent in is known. */ unsure: number;
  /** Half of them waited no longer, in minutes; null: less than half had a reply. */ half: number | null }
export interface FirstReplies extends Waits { slow: Stretch[]; busy: Waits; idle: Waits; /** Those one of our own people began. */ ours: Waits;
  /** Beside: without a reply, as far as is known, and not asking; asked less than ten minutes ago; said without a time; said before the assistant was there; groups of which nothing is kept. */
  quiet: number; early: number; undated: number; earlier: number; silent: number;
  /** The groups that had stretches to answer, and of which nothing the assistant sent was written down. */
  wordless: ReadonlySet<string> }

/**
 * Whether the assistant is asked for something: by a question, or by naming somebody who is none of ours, as what the assistant is called in a group is not
 * written down anywhere. One of ours who only asks a question asks the others.
 */
function asks(text: string | null, sender: string | null, ours: ReadonlyArray<{ senderId: string; label: string }>): boolean {
  if (text === null) return false;
  // An address asks nothing; and one whose name only begins like that of one of ours is none of ours.
  const said = text.replace(/https?:\/\/\S+/g, " "), isOurs = (name: string) => ours.some(({ label }) => name.startsWith(label) && !/^[\p{L}\p{N}]/u.test(name.slice(label.length)));
  return [...said.matchAll(/(?<![\w.+-])@(?=[^\s@])/g)].some(({ index }) => !isOurs(said.slice(index + 1))) || (!ours.some(one => one.senderId === sender) && isQuestion(said));
}

const isSlow = ({ waited }: Stretch) => waited === null || waited[0] > SLOW_MINUTES;
function waitsOf(stretches: readonly Stretch[]): Waits {
  const most = stretches.map(one => one.waited?.[1] ?? Infinity).toSorted((a, b) => a - b), half = most[Math.ceil(most.length / 2) - 1] ?? Infinity;
  return { of: most.length, hit: stretches.filter(isSlow).length, unanswered: stretches.filter(one => one.waited === null).length, unsure: stretches.filter(one => !isSlow(one) && one.waited![1] > SLOW_MINUTES).length, half: half === Infinity ? null : half };
}

function byGroup<T extends { groupId: string }>(all: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const one of all) { const mine = groups.get(one.groupId); if (mine) mine.push(one); else groups.set(one.groupId, [one]); }
  return groups;
}
/** All stretches, whether they count or not; `asked`: something in it asks for an answer. The service does other things between two groups. */
export async function stretchesOf(talk: GroupTalk, ours: OwnPeople): Promise<Array<Stretch & { asked: boolean }>> {
  const found: Array<Stretch & { asked: boolean }> = [];
  const heard = byGroup(talk.heard), sent = byGroup(talk.sent), turns = byGroup(talk.turns);
  for (const { groupId, sessionId, since } of talk.groups) {
    const people = ours.get(groupId) ?? [], running = turns.get(groupId) ?? [];
    // Both in the order of time: when the last of the Turns that had begun by then is over.
    let begun = 0, over = -Infinity;
    const isBusy = (at: number) => { for (let turn; (turn = running[begun]) && Date.parse(turn.from) <= at; begun++) over = Math.max(over, turn.until === null ? Infinity : Date.parse(turn.until)); return over > at; };
    // The earliest that anything sent may have been that was not over before: in the order of when each may have been, the first that is not.
    const maybe = (sent.get(groupId) ?? []).map(one => ({ from: Date.parse(one.from), at: Date.parse(one.at) })).toSorted((a, b) => a.from - b.from);
    let past = 0;
    const mayBeFrom = (at: number) => { while (past < maybe.length && maybe[past]!.at < at) past++; return maybe[past]?.from ?? Infinity; };
    const isReply = (at: number, last: number) => at - last <= GAP_MINUTES * MINUTE;
    const waitedFor = ({ from, last }: Open, reply: GroupTalk["sent"][number] | undefined): Stretch["waited"] => {
      const least = Math.min(mayBeFrom(from), reply ? Date.parse(reply.from) : Infinity);
      return isReply(least, last) ? [Math.max(0, least - from) / MINUTE, reply ? (Date.parse(reply.at) - from) / MINUTE : Infinity] : null;
    };
    const close = (open: Open, reply?: GroupTalk["sent"][number]) => found.push({ groupId, sessionId: reply?.sessionId ?? sessionId, at: open.at, asked: open.asked, waited: waitedFor(open, reply),
      turnId: reply?.turnId ?? null, ours: open.own, busy: isBusy(open.from) });
    let open: Open | null = null;
    // What was said comes before a reply of the same moment.
    const talked = [...(heard.get(groupId) ?? []).filter(said => said.at >= since).map(said => ({ at: Date.parse(said.at), said, reply: undefined })), ...(sent.get(groupId) ?? []).map(reply => ({ at: Date.parse(reply.at), said: undefined, reply }))].toSorted((a, b) => a.at - b.at);
    for (const { at, said, reply } of talked) {
      if (reply) {
        if (open) close(open, isReply(Date.parse(reply.from), open.last) ? reply : undefined);
        open = null;
        continue;
      }
      if (open && !isReply(at, open.last)) { close(open); open = null; }
      open ??= { at: said.at, from: at, last: at, asked: false, own: people.some(one => one.senderId === said.sender) };
      open.last = at; open.asked ||= asks(said.text, said.sender, people);
    }
    if (open) close(open);
    await aMoment();
  }
  return found;
}
interface Open { at: string; from: number; last: number; asked: boolean; own: boolean }

/** Of one window, by when the first thing was said. */
export function firstReplies(talk: Pick<GroupTalk, "heard" | "undated" | "sent" | "groups">, all: Awaited<ReturnType<typeof stretchesOf>>, { from, to }: NumbersWindow, now: string): FirstReplies {
  const within = (at: string) => at >= from && at < to, here = all.filter(one => within(one.at)), hasReply = (one: Stretch) => one.waited !== null && one.waited[1] < Infinity, left = here.filter(one => !hasReply(one));
  const early = left.filter(one => one.asked && Date.parse(now) - Date.parse(one.at) <= SLOW_MINUTES * MINUTE).length;
  const counted: Stretch[] = here.filter(one => hasReply(one) || (one.asked && Date.parse(now) - Date.parse(one.at) > SLOW_MINUTES * MINUTE));
  const since = new Map(talk.groups.map(one => [one.groupId, one.since])), heard = talk.heard.filter(said => within(said.at)), there = heard.filter(said => said.at >= since.get(said.groupId)!), kept = new Set(there.map(said => said.groupId));
  const spoke = new Set([...counted.filter(one => one.waited !== null), ...talk.sent.filter(one => one.at >= from && one.from < to)].map(one => one.groupId));
  return { ...waitsOf(counted), wordless: new Set(counted.map(one => one.groupId).filter(id => !spoke.has(id))), busy: waitsOf(counted.filter(one => one.busy)), idle: waitsOf(counted.filter(one => !one.busy)), ours: waitsOf(counted.filter(one => one.ours)),
    slow: counted.filter(isSlow).toSorted((a, b) => a.at < b.at ? 1 : -1),
    quiet: left.filter(one => !one.asked).length, early, undated: talk.undated.filter(within).length, earlier: heard.length - there.length, silent: talk.groups.filter(one => !one.retired && one.since < to && !kept.has(one.groupId)).length };
}
