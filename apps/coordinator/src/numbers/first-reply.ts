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
  /** Minutes until the first word; null: none came. */
  waited: number | null; turnId: string | null;
  /** When it was sent is not known, only when its Turn was over. */
  turnEnds: boolean;
  /** The assistant was in a Turn when the first thing was said. */
  busy: boolean;
}
export interface Waits { of: number; hit: number; unanswered: number; /** Half of them waited no longer, in minutes; null: less than half had a reply. */ half: number | null }
export interface FirstReplies extends Waits { slow: Stretch[]; busy: Waits; idle: Waits; turnEnds: number;
  /** Beside: without a reply and not asking; asked less than ten minutes ago; said without a time; groups of which nothing is kept. */
  quiet: number; early: number; undated: number; silent: number }

/**
 * Whether the assistant is asked for something: by a question, or by naming somebody who is none of ours, as what the assistant is called in a group is not
 * written down anywhere. One of ours who only asks a question asks the others.
 */
function asks(text: string | null, sender: string | null, ours: ReadonlyArray<{ senderId: string; label: string }>): boolean {
  if (text === null) return false;
  const named = ours.map(one => `@${one.label}`).toSorted((a, b) => b.length - a.length).reduce((rest, name) => rest.replaceAll(name, " "), text);
  return /(?<![\w.+-])@[^\s@]/.test(named) || (!ours.some(one => one.senderId === sender) && isQuestion(text.replace(/https?:\/\/\S+/g, " ")));
}

function waitsOf(stretches: readonly Stretch[]): Waits {
  const waited = stretches.map(one => one.waited ?? Infinity).toSorted((a, b) => a - b), half = waited[Math.ceil(waited.length / 2) - 1] ?? Infinity;
  return { of: waited.length, hit: waited.filter(minutes => minutes > SLOW_MINUTES).length, unanswered: waited.filter(minutes => minutes === Infinity).length, half: half === Infinity ? null : half };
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
  for (const { groupId, sessionId } of talk.groups) {
    const people = ours.get(groupId) ?? [], running = turns.get(groupId) ?? [];
    // Both in the order of time: when the last of the Turns that had begun by then is over.
    let begun = 0, over = -Infinity;
    const isBusy = (at: number) => { for (let turn; (turn = running[begun]) && Date.parse(turn.from) <= at; begun++) over = Math.max(over, turn.until === null ? Infinity : Date.parse(turn.until)); return over > at; };
    const close = ({ at, from, asked }: Open, reply?: GroupTalk["sent"][number]) => found.push({ groupId, sessionId: reply?.sessionId ?? sessionId, at, asked, waited: reply ? (Date.parse(reply.at) - from) / MINUTE : null,
      turnId: reply?.turnId ?? null, turnEnds: reply?.turnEnds ?? false, busy: isBusy(from) });
    let open: Open | null = null;
    // What was said comes before a reply of the same moment.
    const talked = [...(heard.get(groupId) ?? []).map(said => ({ at: Date.parse(said.at), said, reply: undefined })), ...(sent.get(groupId) ?? []).map(reply => ({ at: Date.parse(reply.at), said: undefined, reply }))].toSorted((a, b) => a.at - b.at);
    for (const { at, said, reply } of talked) {
      if (reply) {
        if (open) close(open, Date.parse(reply.from) - open.last <= GAP_MINUTES * MINUTE ? reply : undefined);
        open = null;
        continue;
      }
      if (open && at - open.last > GAP_MINUTES * MINUTE) { close(open); open = null; }
      open ??= { at: said.at, from: at, last: at, asked: false };
      open.last = at; open.asked ||= asks(said.text, said.sender, people);
    }
    if (open) close(open);
    await aMoment();
  }
  return found;
}
interface Open { at: string; from: number; last: number; asked: boolean }

/** Of one window, by when the first thing was said. */
export function firstReplies(talk: Pick<GroupTalk, "heard" | "undated" | "groups">, all: Awaited<ReturnType<typeof stretchesOf>>, { from, to }: NumbersWindow, now: string): FirstReplies {
  const within = (at: string) => at >= from && at < to, here = all.filter(one => within(one.at)), left = here.filter(one => one.waited === null);
  const early = left.filter(one => one.asked && Date.parse(now) - Date.parse(one.at) <= SLOW_MINUTES * MINUTE).length;
  const counted: Stretch[] = here.filter(one => one.waited !== null || (one.asked && Date.parse(now) - Date.parse(one.at) > SLOW_MINUTES * MINUTE));
  const kept = new Set(talk.heard.filter(said => within(said.at)).map(said => said.groupId));
  return { ...waitsOf(counted), busy: waitsOf(counted.filter(one => one.busy)), idle: waitsOf(counted.filter(one => !one.busy)), turnEnds: counted.filter(one => one.turnEnds).length,
    slow: counted.filter(one => one.waited === null || one.waited > SLOW_MINUTES).toSorted((a, b) => a.at < b.at ? 1 : -1),
    quiet: left.filter(one => !one.asked).length, early, undated: talk.undated.filter(within).length, silent: talk.groups.filter(one => !one.retired && one.at < to && !kept.has(one.groupId)).length };
}
