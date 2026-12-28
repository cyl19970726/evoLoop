/**
 * What each agent did today, stretch by stretch (canvas board 84). Made of the day's scheduling events (`work-board/events`): when a Run or the
 * Turn of a message began and when it ended. The words of a message are not among them.
 */
import { ownSessionNoted, ownSessionSaid } from "@evoloop/contracts/own-session-store";
import type { SchedEvent } from "@evoloop/contracts/work-board";
import { clockTime } from "./day";
import type { DaySaid } from "./heard";
import type { ResourceTypes } from "./resources";
import type { TeamMember } from "./team";

export interface DayTurn {
  /** Of the Run, or of the message that began the Turn. */
  id: string;
  sessionId: string;
  from: string;
  /** Null: it goes on, or its end was never told. */
  to: string | null;
  /** The last that was told of it. */
  last: string;
  taskId: string | null;
  title: string | null;
  /** Asked for and not begun: nobody is at it yet. */
  waits?: true;
}
export interface TeamDay {
  /** The day it was read for, `YYYY-MM-DD`, and the zone that day was counted in. */
  day: string;
  zone: string;
  turns: DayTurn[];
  /** The messages sent today, by whom and to which Session, in the order they were sent. */
  said: DaySaid[];
  /** Whose each Session was, as `TeamMember.id`: the team does not list one that was changed for another. Null: it cannot be told. */
  owners: Record<string, string | null>;
  /** Up to where each kind of event was read; null: nothing yet. The day is read on from here, not again. */
  after: { task: number | null; message: number | null };
  /** False: there is more of the day. Events come oldest first, so what is missing is the newest. */
  whole: boolean;
}

const going = new Set(["running", "processing"]);

/** The turns after some more events of the same day, oldest first. `start`: when the day began, for what was going on before it did. */
export function withEvents(turns: readonly DayTurn[], events: readonly SchedEvent[], start: string): DayTurn[] {
  // The last of each: words put back for want of room are tried again under the same id, and make another one.
  const all = [...turns], places = new Map(all.map((turn, place) => [turn.id, place]));
  for (const { kind, at, sessionId, taskId, subject, prior, next } of events) {
    // Words put into a Turn that is going on begin none (`message.inserted`).
    if (!sessionId || kind === "message.inserted" || !["run", "message", "input"].includes(subject.kind)) continue;
    const { id } = subject, place = places.get(id), old = place === undefined ? undefined : all[place];
    const put = (more: Partial<DayTurn> & Pick<DayTurn, "from" | "to">, another = false) => {
      const turn = { id, sessionId, taskId: taskId ?? old?.taskId ?? null, title: subject.title ?? old?.title ?? null, last: at, ...more };
      if (place === undefined || another) places.set(id, all.push(turn) - 1); else all[place] = turn;
    };
    if (kind === "task.run_requested") put({ from: at, to: null, waits: true });
    // Words said straight in are written as an input when their Turn begins, and as a message, under the same id, from then on.
    else if (kind === "message.started" || next && going.has(next)) {
      // On again after nobody knew of it: the same one. With nothing told of it today, it is from before the day.
      if (prior === "unknown") put({ from: !old ? start : old.waits ? at : old.from, to: null });
      else put({ from: at, to: null }, !!old?.to);
    }
    // Nobody knows whether it goes on. What is drawn ends here, also when that is settled hours later.
    else if (prior && going.has(prior)) put({ from: old && !old.waits ? old.from : start, to: at });
    // Asked for, perhaps before the day, and nobody knows whether it began: it did not go on until that is told.
    else if (next === "unknown" && (old?.waits || prior === "dispatching")) put({ from: old?.from ?? at, to: null, waits: true });
    // Done, and its beginning was never told: that it was is all that is known.
    else if (old?.waits && next === "completed") { const then = prior === "unknown" ? old.last : at; put({ from: then, to: then }); }
  }
  return all;
}

/** `now`: goes on. `waits`: for the person. */
export interface Stretch { from: number; to: number; look: "done" | "now" | "waits" | "stopped"; taskId: string | null; title: string | null;
  /** Since when they wait or stand still, where that is from before the day. */
  began?: number }
/** `at`: up to when it is known what goes on. `whole`: the day was read to its end; else nothing without an end is known to go on. */
export interface Standing {
  start: number; at: number; whole: boolean;
  /** Whether a Session of theirs is at work now. */
  works(sessionId: string): boolean;
  /** Since when they wait for the person. `holds`: with a question in the middle of a Turn, which goes no further meanwhile. */
  asks?: { since: number; holds: boolean } | null;
  stopped?: { since: number } | null;
}

/** A Task taken up again so soon was not put down. */
const joinMs = 2 * 60_000;
/** What is left of `one` where `other` is not. */
const without = (one: Stretch, other: { from: number; to: number }): Stretch[] => other.to <= one.from || other.from >= one.to ? [one]
  : [...other.from > one.from ? [{ ...one, to: other.from }] : [], ...other.to < one.to ? [{ ...one, from: other.to }] : []];

/** The bars of one agent, in order, none over another. */
export function stretchesOf(turns: readonly DayTurn[], { start, at, whole, works, asks, stopped }: Standing): Stretch[] {
  const drawn = turns.filter(turn => !turn.waits).flatMap((turn): Stretch[] => {
    const goes = whole && turn.to === null && works(turn.sessionId), from = Math.max(Date.parse(turn.from), start);
    const to = goes ? at : Date.parse(turn.to ?? turn.last);
    return to < start || from > at ? [] : [{ from, to: Math.max(from, to), look: goes ? "now" : "done", taskId: turn.taskId, title: turn.title }];
  }).sort((a, b) => a.from - b.from || a.to - b.to);
  let bars: Stretch[] = [];
  for (const bar of drawn) {
    // Two Sessions at once: what began later is on top, but a word said meanwhile does not hide a Task.
    const over = bars.filter(other => other.taskId && !bar.taskId), rest = over.reduce<Stretch[]>((pieces, other) => pieces.flatMap(piece => without(piece, other)), [bar]);
    bars = [...bars.flatMap(other => over.includes(other) ? [other] : without(other, bar)), ...rest];
  }
  bars = bars.sort((a, b) => a.from - b.from).reduce<Stretch[]>((joined, bar) => {
    const before = joined.at(-1);
    if (!before || before.taskId !== bar.taskId || bar.from - before.to >= joinMs) return [...joined, bar];
    return [...joined.slice(0, -1), { ...before, to: Math.max(before.to, bar.to), look: before.look === "now" ? "now" : bar.look, title: bar.title ?? before.title }];
  }, []);
  const mark = (since: number, look: "waits" | "stopped") => {
    const from = Math.min(at, Math.max(since, start));
    // What they were at before that is over.
    bars = [...bars.flatMap(bar => without(bar, { from, to: Infinity })).map((bar): Stretch => bar.look === "now" ? { ...bar, look: "done" } : bar),
      { from, to: at, look, taskId: null, title: null, ...since < from && { began: since } }];
  };
  // A decision asked for holds nobody: they wait only once they are at nothing else.
  if (asks && (asks.holds || !bars.some(bar => bar.look === "now"))) mark(asks.holds ? asks.since : Math.max(asks.since, bars.at(-1)?.to ?? 0), "waits");
  if (stopped) mark(stopped.since, "stopped");
  return bars;
}

/** The team, each with the Sessions the day tells were theirs, too: what one handed over from the Session before is still theirs. */
export function withPast<T extends Pick<TeamMember, "id" | "sessionIds">>(members: readonly T[], owners: TeamDay["owners"] | undefined): readonly T[] {
  if (!owners) return members;
  const listed = new Set(members.flatMap(member => member.sessionIds));
  return members.map(member => { const past = Object.keys(owners).filter(id => owners[id] === member.id && !listed.has(id)); return past.length ? { ...member, sessionIds: [...member.sessionIds, ...past] } : member; });
}
/** The turns of each, by `TeamMember.id`. What cannot be told whose it was is nobody's. */
export function turnsOfEach({ turns, owners }: Pick<TeamDay, "turns" | "owners">, members: ReadonlyArray<Pick<TeamMember, "id" | "sessionIds">>): Map<string, DayTurn[]> {
  const now = new Map(members.flatMap(member => member.sessionIds.map(session => [session, member.id] as const))), each = new Map<string, DayTurn[]>();
  for (const turn of turns) { const owner = now.get(turn.sessionId) ?? owners[turn.sessionId]; if (owner) each.set(owner, [...each.get(owner) ?? [], turn]); }
  return each;
}
/** The Tasks somebody was at today, the one last heard of first. */
export function tasksAt(turns: readonly DayTurn[]): Array<{ id: string; title: string | null; last: string }> {
  const tasks = new Map<string, { id: string; title: string | null; last: string }>();
  for (const { waits, taskId, title, last } of turns) {
    if (waits || !taskId) continue;
    const old = tasks.get(taskId);
    tasks.set(taskId, { id: taskId, title: old && old.last > last ? old.title ?? title : title ?? old?.title ?? null, last: old && old.last > last ? old.last : last });
  }
  return [...tasks.values()].sort((a, b) => b.last.localeCompare(a.last));
}
/** How many different Tasks somebody was at today. */
export const tasksOf = (turns: readonly DayTurn[]): number => tasksAt(turns).length;

const hourMs = 3_600_000;
/** From the hour in which the first of them began to be at something, up to now. */
export function axisOf(rows: ReadonlyArray<readonly Stretch[]>, start: number, now: number): { from: number; to: number } {
  const begins = rows.flatMap(bars => bars.filter(bar => bar.look === "done" || bar.look === "now").map(bar => bar.from));
  const first = begins.length ? Math.min(...begins) : now;
  return { from: start + Math.max(0, Math.floor((first - start) / hourMs)) * hourMs, to: now };
}
/** The hours written over it: as many as there is room for, `room` being what one takes of `width`. */
export function hoursOf({ from, to }: { from: number; to: number }, width: number, room: number, zone: string): Array<{ at: number; text: string }> {
  const x = (at: number) => (at - from) / Math.max(1, to - from) * width;
  const step = [1, 2, 3, 4, 6, 12, 24].find(hours => x(from + hours * hourMs) >= room) ?? 24, hours: Array<{ at: number; text: string }> = [];
  // The first stands at the edge; the others over their hour, and none past the end.
  for (let at = from; at === from || x(at) + room / 2 <= width; at += step * hourMs) hours.push({ at, text: clockTime(at, zone) });
  return hours;
}

/**
 * What is being done about a stop: what was written on the Task it stopped in, once it had stopped. What was written before is about
 * something else, and a note of the publication carries the words from before it. `again`: when they said they look at it again, which the service
 * says for nobody. `noted`: the service wrote it itself, in the lead's name. `what`: the first sentence; `whole`: all of it, where that is more.
 */
export function seenTo(followUp: ResourceTypes["taskFollowUp"]["followUp"] | undefined, since: string | null): { by: string; what: string; again: string | null; noted?: true; whole?: string } | null {
  if (!followUp || followUp.publication || !since || Date.parse(followUp.updatedAt) < Date.parse(since)) return null;
  const all = ownSessionSaid(followUp.actionTaken.trim()), short = (words: string) => words.replace(/[。.]$/u, ""), what = short(all.split(/\r?\n/, 1)[0]!.split(/(?<=[。！？])/u, 1)[0]!);
  return !what ? null : followUp.reason === ownSessionNoted ? { by: followUp.actorId, what, again: null, noted: true } : { by: followUp.actorId, what, again: followUp.nextCheckAt, ...short(all) !== what && { whole: all } };
}
