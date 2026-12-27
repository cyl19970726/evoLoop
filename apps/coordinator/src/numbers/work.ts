// Which work that was sent out stood still (docs/architecture/contracts.md, 改前改后的数).
import type { StoppedBy } from "./access.js";
import type { NumbersWindow, ProviderHeld, SessionStall, TurnSpan, TurnStop, WorkRecorded, WorkStep } from "@evoloop/adapter-postgres/numbers";

/** One time a Task was sent out, and one stretch of it in somebody's hands: from when until when; null: it still is. */
interface Held { taskId: string; to: string; session: boolean; sentAt: string; from: string; until: string | null;
  /** Only its place in the Session's line says so. */
  lined: boolean }
interface Sent { taskId: string; at: string; session: boolean }
export interface StalledTask { taskId: string; at: string; sessionId: string; causes: string[]; times: number; open: boolean }
export interface StalledWork {
  /** Tasks sent out to a Session in the window, also those that never got a Turn. */
  of: number;
  /** Of these, the ones that stood still while in hand, newest first. */
  hits: StalledTask[];
  /** Of the same, the ones that failed to start and did not start for as long. A number of its own: a Task can be in both, so the two are no sum. */
  unstarted: StalledTask[];
  /** Of these, the ones a Turn of which the owner or the Leader stopped. */
  stopped: number;
  /** How often in the window a Session stood still, and with none of the work it had in hand. */
  idle: number;
  /** Tasks handed to a person or to somebody outside in the window, and to no Session: whether they stood still is not seen here. */
  outside: number;
}

/** How long it has to stand. The same on both sides, whatever the instance tells its Leader after. */
export const STILL_MS = 10 * 60_000;
/** Steps of one moment, in the order in which work goes: what sends a Task back puts it in the line as well, in the same moment. */
const ORDER = { dispatched: 0, delivered: 1, sentBack: 2, lined: 3, refused: 4, unlined: 5, released: 6, closed: 7 } as const;
const within = (at: string, window: NumbersWindow) => at >= window.from && at < window.to;
const lasts = (from: string, until: string) => Date.parse(until) - Date.parse(from) >= STILL_MS;
function by<T>(all: readonly T[], key: (one: T) => string): Map<string, T[]> {
  const found = new Map<string, T[]>();
  for (const one of all) { const mine = found.get(key(one)); if (mine) mine.push(one); else found.set(key(one), [one]); }
  return found;
}
const earlier = (a: string | null, b: string | null) => a === null ? b : b === null || a < b ? a : b;

/**
 * In whose hands each Task was. It is sent out once more only when nobody has it, or somebody else gets it: its place in a line, the assignment that follows, a
 * confirmation and a started Run each write another record of the same sending. Handed in, it is in nobody's hands; sent back, it is in the same ones again, and
 * still the same sending.
 */
export function inHand(steps: readonly WorkStep[]): { sent: Sent[]; held: Held[] } {
  const sent: Sent[] = [], held: Held[] = [];
  for (const [taskId, mine] of by(steps, step => step.taskId)) {
    const hand: { now: Held | null; before: Held | null } = { now: null, before: null };
    const put = (at: string) => { if (hand.now) { held.push({ ...hand.now, until: at }); hand.before = hand.now; hand.now = null; } };
    for (const step of mine.toSorted((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : ORDER[a.kind] - ORDER[b.kind])) {
      if (step.kind === "lined" || step.kind === "dispatched" || step.kind === "refused") {
        // A start that was refused sends out what nobody has; it takes nothing from anybody.
        if (step.kind === "refused" && hand.now) continue;
        if (hand.now?.to === step.to) { hand.now.lined &&= step.kind === "lined"; continue; }
        put(step.at);
        sent.push({ taskId, at: step.at, session: step.session });
        hand.now = { taskId, to: step.to, session: step.session, sentAt: step.at, from: step.at, until: null, lined: step.kind === "lined" };
      } else if (step.kind === "sentBack") {
        if (!hand.now && hand.before) hand.now = { ...hand.before, from: step.at, until: null };
      } else if (step.kind === "delivered" || step.kind === "closed") {
        put(step.at);
        if (step.kind === "closed") hand.before = null;
      } else {
        // Taken from one who has it, or had it last. Out of the line, it stays with a Session it was assigned to as well.
        const last = hand.now ?? hand.before;
        if (last?.to !== step.to || step.kind === "unlined" && !last.lined) continue;
        put(step.at);
        hand.before = null;
      }
    }
    if (hand.now) held.push(hand.now);
  }
  return { sent, held };
}

/** One stretch in which a Session stood still: at which Task, null where that cannot be told or it was at none; why; and who had stopped its Turn. */
interface Stood { sessionId: string; taskId: string | null; cause: string; at: string; until: string | null; stoppedBy: string | null }

/** What one Session had, each the oldest first. `opened`: when somebody decided what a closed gate waits for. */
export interface Had { stalls: SessionStall[]; turns: TurnSpan[]; stops: TurnStop[]; holds: ProviderHeld[]; opened: string[] }
interface Span { from: string; until: string | null }
/** A stretch in which nothing ran, after `last` and up to `next`; null where the record of it begins or ends without a Turn. */
interface Gap extends Span { last: TurnSpan | null; next: TurnSpan | null }
const later = (a: string, b: string) => a > b ? a : b;
const meets = (one: Span, { from, until }: Span) => (until === null || one.from < until) && (one.until === null || one.until > from);
/** What two stretches have in common; it may be nothing. */
const both = (a: Span, b: Span): Span => ({ from: later(a.from, b.from), until: earlier(a.until, b.until) });

/**
 * Where nothing ran. What waits is written down as a stall whatever the Session does meanwhile, again each time it is put back in the queue, and again for the next
 * that waits, back to when that one came. So the records together only say when to look.
 */
function gapsOf({ stalls, turns }: Had): Gap[] {
  const covers: Span[] = [], gaps: Gap[] = [];
  for (const { from, until } of stalls.toSorted((a, b) => a.from < b.from ? -1 : 1)) {
    const before = covers.at(-1);
    if (before && (before.until === null || from <= before.until)) before.until = before.until === null || until === null ? null : later(before.until, until);
    else covers.push({ from, until });
  }
  const ran = turns.filter(turn => turn.begun);
  let first = 0;
  for (const cover of covers) {
    let from = cover.from, last: TurnSpan | null = null, runs = false;
    // Both go forward in time: what ended before this one ended before the next as well.
    while (first < ran.length && ran[first]!.until !== null && ran[first]!.until! <= from) first++;
    for (let n = first; n < ran.length && (cover.until === null || ran[n]!.from < cover.until); n++) {
      const turn = ran[n]!;
      if (turn.from > from) gaps.push({ from, until: turn.from, last, next: turn });
      if (turn.until === null) { runs = true; break; }
      if (turn.until >= from) { from = turn.until; last = turn; }
    }
    if (!runs) gaps.push({ from, until: cover.until, last, next: null });
  }
  return gaps;
}

/** A Run whose start could not be sent is reserved as before: it has waited all the while. One that did begin is not reserved again. */
function rejoined(turns: readonly TurnSpan[]): TurnSpan[] {
  const waiting = new Map<string, TurnSpan>(), all: TurnSpan[] = [];
  for (const turn of turns) {
    const before = waiting.get(turn.id);
    if (!turn.begun && before) { before.until = turn.until; before.state = turn.state; continue; }
    const one = { ...turn };
    all.push(one);
    if (!turn.begun) waiting.set(turn.id, one);
  }
  return all;
}

/**
 * Each stretch in which it stood, and the one thing it stood at. As long as its gate is closed that is the Turn it closed at; once it is open, or where it never
 * closed, what comes next and does not begin. What waits behind that is not standing.
 */
export function stood(sessionId: string, given: Had, now: string): Stood[] {
  const had = { ...given, turns: rejoined(given.turns) }, turnsOf = by(had.turns, turn => turn.id), reserved = had.turns.filter(turn => !turn.begun), long = ({ from, until }: Span) => lasts(from, until ?? now);
  const at = (span: Span, one: Omit<Stood, "sessionId" | "at" | "until">): Stood => ({ sessionId, at: span.from, until: span.until, ...one });
  const behind = (span: Span, turn: TurnSpan | undefined): Stood => {
    if (!turn) return at(span, { taskId: null, cause: "unread", stoppedBy: null });
    // A Turn that was stopped and failed by itself failed by itself; one stopped after it already stood was not what stood it still.
    const stop = turn.category ? undefined : had.stops.find(stop => stop.turnId === turn.id && stop.at <= span.from);
    return at(span, { taskId: turn.taskId, stoppedBy: stop?.by ?? null, cause: turn.category ?? (stop ? "stopped" : turn.state === "unknown" ? "outcome_unknown" : "unread") });
  };
  return gapsOf(had).flatMap((gap): Stood[] => {
    const { last } = gap, over = had.stalls.filter(stall => meets(stall, gap)), shut = (stall: SessionStall) => stall.cause === "recovery_blocked" || stall.cause === "message_unknown";
    const closed = over.filter(shut).map(stall => {
      // By the beginning of the Turn: its end is written a little later than the gate, and can be lost, found and lost again. One that was found while the gate
      // stayed closed, and then did not get done, ended a second time without a second record: here it stands at that end. What did get done stood for what was before.
      const mine = turnsOf.get(stall.sourceId) ?? [], atLast = last !== null && last.id === stall.sourceId && last.state !== "completed";
      return { ...both(gap, stall), turn: atLast ? last : mine.findLast(turn => turn.from <= stall.from) ?? mine[0] };
    });
    // Only one stall of a Session is written down at a time, so while what waits is, a gate that closes at a Turn is not. It stays open after a Run that somebody
    // asked to stop, unless nobody knows whether that ended.
    if (last && last.state !== "completed" && (last.state === "unknown" || !had.stops.some(stop => stop.turnId === last.id && stop.expected)) && !closed.some(one => one.turn === last))
      closed.unshift({ ...both(gap, { from: gap.from, until: had.opened.find(open => open >= gap.from) ?? null }), turn: last });
    /** What comes next in a stretch with an open gate: a Run that is reserved, what did begin in the end, or what waits; the first that waited as long. */
    const next = (span: Span): Stood[] => {
      const waits: Array<Span & { taskId: string | null }> = [
        ...reserved.filter(turn => meets(turn, span)).map(turn => ({ ...both(span, turn), taskId: turn.taskId })),
        ...gap.next && gap.next.from === span.until ? [{ ...both(span, { from: gap.next.since, until: null }), taskId: gap.next.taskId }] : [],
        ...over.toSorted((a, b) => a.until === b.until ? 0 : earlier(a.until, b.until) === a.until ? 1 : -1).map(stall => ({ ...both(span, stall), taskId: stall.nextTaskId })),
      ];
      const one = waits.find(long);
      return one ? [at(one, { taskId: one.taskId, stoppedBy: null,
        cause: had.holds.find(hold => meets(hold, one))?.category ?? (over.some(stall => stall.cause === "connection_unavailable") ? "connection_unavailable" : "not_started") })] : [];
    };
    const all: Stood[] = [];
    let from = gap.from;
    for (const { turn, ...span } of closed.toSorted((a, b) => a.from < b.from ? -1 : 1)) {
      if (span.from > from) all.push(...next({ from, until: span.from }));
      if (long(span)) all.push(behind(span, turn));
      if (span.until === null) return all;
      from = later(from, span.until);
    }
    return [...all, ...next({ from, until: gap.until })];
  });
}

/** When each time began: two records of one moment are one time. */
function times(all: readonly Stood[], now: string): string[] {
  const began: string[] = [];
  let end = "";
  for (const one of all.toSorted((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0)) {
    if (one.at >= end) began.push(one.at);
    if ((one.until ?? now) > end) end = one.until ?? now;
  }
  return began;
}

export function stalledWork(work: Omit<WorkRecorded, "titles">, window: NumbersWindow, now: string, who: (actorId: string) => StoppedBy): StalledWork {
  const { sent, held } = inHand(work.steps), heldOf = by(held, mine => mine.taskId);
  const turnsOf = by(work.turns, turn => turn.sessionId), stopsOf = by(work.stops, stop => stop.sessionId), holdsOf = by(work.holds, hold => hold.sessionId);
  const inWindow = sent.filter(sending => within(sending.at, window));
  const out = new Set(inWindow.filter(sending => sending.session).map(sending => sending.taskId));
  type Found = Map<string, Array<Stood & { mine: Held }>>;
  const still: Found = new Map(), failed: Found = new Map(), idle: Stood[] = [];
  const add = (one: Stood, found: Found) => {
    const by = one.stoppedBy === null ? null : who(one.stoppedBy);
    if (by === "hand") return;
    // As long as it was in hand: given to somebody else after a minute, it stood for a minute. A start that failed says nothing about a sending after it.
    const mine = one.taskId === null ? undefined : heldOf.get(one.taskId)?.find(mine => mine.to === one.sessionId && (found === still || mine.from <= one.at) && lasts(later(one.at, mine.from), earlier(one.until, mine.until) ?? now));
    if (!mine) { if (found === still) idle.push(one); return; }
    if (within(mine.sentAt, window)) (found.get(mine.taskId) ?? found.set(mine.taskId, []).get(mine.taskId)!).push({ ...one, cause: by === "unknown" ? "unread" : one.cause, at: later(one.at, mine.from), until: earlier(one.until, mine.until), mine });
  };
  for (const [sessionId, stalls] of by(work.stalls, stall => stall.sessionId))
    for (const one of stood(sessionId, { stalls, turns: turnsOf.get(sessionId) ?? [], stops: stopsOf.get(sessionId) ?? [], holds: holdsOf.get(sessionId) ?? [],
      opened: work.opened.flatMap(open => open.sessionId === sessionId ? [open.at] : []) }, now)) add(one, still);
  // A start that failed: until the Task did start.
  for (const { from, ...failure } of work.startFailures) add({ ...failure, at: from, stoppedBy: null }, failed);
  const tasks = (found: Found) => [...found].map(([taskId, all]): StalledTask => {
    // Sent out twice in the window it is one Task, shown by its last sending that stood still.
    const last = all.toSorted((a, b) => a.mine.sentAt < b.mine.sentAt ? 1 : -1)[0]!;
    return { taskId, at: last.mine.sentAt, sessionId: last.sessionId, causes: [...new Set(all.map(one => one.cause))], times: times(all, now).length, open: all.some(one => one.until === null) };
  }).toSorted((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.taskId < b.taskId ? -1 : 1);
  const stopped = new Set(work.stops.filter(stop => who(stop.by) === "hand").flatMap(stop => {
    const mine = stop.taskId === null ? undefined : heldOf.get(stop.taskId)?.find(mine => mine.to === stop.sessionId && mine.from <= stop.at && (mine.until === null || stop.at < mine.until));
    return mine && within(mine.sentAt, window) ? [mine.taskId] : [];
  }));
  return { of: out.size, hits: tasks(still), unstarted: tasks(failed), stopped: stopped.size,
    idle: idle.filter(one => within(one.at, window)).length,
    outside: new Set(inWindow.map(sending => sending.taskId).filter(taskId => !out.has(taskId))).size };
}
