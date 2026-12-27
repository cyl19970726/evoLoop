// Which work that was sent out stood still (docs/architecture/contracts.md, 改前改后的数).
import type { StoppedBy } from "./access.js";
import type { NumbersWindow, SessionStall, TurnSpan, WorkRecorded, WorkStep } from "@evoloop/adapter-postgres/numbers";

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

/** One time a Session stood still: at which Task, why, and who had stopped its Turn. */
interface Stood { sessionId: string; taskId: string | null; cause: string; at: string; until: string | null; stoppedBy: string | null }

/** What one Session had while it stood still. */
type Had = Pick<WorkRecorded, "turns" | "stops" | "holds">;
const meets = (one: { from: string; until: string | null }, from: string, until: string | null) => (until === null || one.from < until) && (one.until === null || one.until > from);

/**
 * `had`: its Session's, the oldest first. A message that waits long enough is written down as a stall whatever the Session does meanwhile, and again each time it
 * is put back in the queue; the Session stands only where no Turn of its own runs, and each time that lasts is one.
 */
export function stood(stall: SessionStall, had: Had, now: string): Stood[] {
  const { sessionId } = stall;
  /** Behind a Turn that failed, or whose end was lost: it stands at that one. */
  const behind = (turn: TurnSpan, at: string, until: string | null): Stood => {
    // A Turn that was stopped and failed by itself failed by itself; one stopped after it already stood was not what stood it still.
    const stop = turn.category ? undefined : had.stops.find(stop => stop.turnId === turn.id && stop.at <= at);
    return { sessionId, taskId: turn.taskId, at, until, stoppedBy: stop?.by ?? null, cause: turn.category ?? (stop ? "stopped" : turn.state === "unknown" ? "outcome_unknown" : "unread") };
  };
  /** Nothing failed, and what comes next does not begin: a Run that was reserved and waited as long, or else what waits. */
  const before = (at: string, until: string | null): Stood => {
    const reserved = had.turns.find(turn => !turn.begun && lasts(turn.from > at ? turn.from : at, earlier(turn.until, until) ?? now));
    return { sessionId, taskId: reserved ? reserved.taskId : stall.nextTaskId, at, until, stoppedBy: null,
      cause: had.holds.find(hold => meets(hold, at, until))?.category ?? (stall.cause === "connection_unavailable" ? stall.cause : "not_started") };
  };
  if (stall.cause === "idle_queue") return [before(stall.from, stall.until)];
  if (stall.cause === "recovery_blocked" || stall.cause === "message_unknown") {
    const mine = had.turns.filter(turn => turn.id === stall.sourceId);
    // The end of a Turn can be lost, found and lost again: the one it stands at is the last before.
    const turn = mine.findLast(turn => turn.until !== null && turn.until <= stall.from) ?? mine.at(-1);
    return [turn ? behind(turn, stall.from, stall.until) : { sessionId, taskId: null, cause: "unread", at: stall.from, until: stall.until, stoppedBy: null }];
  }
  const all: Stood[] = [];
  let at = stall.from, last: TurnSpan | null = null;
  const free = (until: string | null) => { if (lasts(at, until ?? now)) all.push(last && last.state !== "completed" ? behind(last, at, until) : before(at, until)); };
  for (const turn of had.turns) {
    if (!turn.begun || !meets(turn, stall.from, stall.until)) continue;
    free(turn.from);
    if (turn.until === null) return all;
    if (turn.until > at) { at = turn.until; last = turn; }
  }
  free(stall.until);
  return all;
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
  const holding = (taskId: string | null, sessionId: string, at: string) =>
    taskId === null ? undefined : heldOf.get(taskId)?.find(mine => mine.to === sessionId && mine.from <= at && (mine.until === null || at < mine.until));
  const found = new Map<string, Array<Stood & { mine: Held }>>();
  const idle: Stood[] = [];
  const add = (one: Stood, isStall: boolean) => {
    const by = one.stoppedBy === null ? null : who(one.stoppedBy);
    if (by === "hand" || !lasts(one.at, one.until ?? now)) return;
    const mine = holding(one.taskId, one.sessionId, one.at);
    if (!mine) { if (isStall) idle.push(one); return; }
    // As long as it was in hand: given to somebody else after a minute, it stood for a minute.
    const until = earlier(one.until, mine.until);
    if (within(mine.sentAt, window) && lasts(one.at, until ?? now)) (found.get(mine.taskId) ?? found.set(mine.taskId, []).get(mine.taskId)!).push({ ...one, cause: by === "unknown" ? "unread" : one.cause, until, mine });
  };
  for (const stall of work.stalls) {
    const had = { turns: turnsOf.get(stall.sessionId) ?? [], stops: stopsOf.get(stall.sessionId) ?? [], holds: holdsOf.get(stall.sessionId) ?? [] };
    for (const one of stood(stall, had, now)) add(one, true);
  }
  // A start that failed: until the Task did start.
  for (const failure of work.startFailures) add({ ...failure, at: failure.from, stoppedBy: null }, false);
  const hits = [...found].map(([taskId, all]): StalledTask => {
    // Sent out twice in the window it is one Task, shown by its last sending that stood still.
    const last = all.toSorted((a, b) => a.mine.sentAt < b.mine.sentAt ? 1 : -1)[0]!;
    return { taskId, at: last.mine.sentAt, sessionId: last.sessionId, causes: [...new Set(all.map(one => one.cause))], times: times(all, now).length, open: all.some(one => one.until === null) };
  });
  const stopped = new Set(work.stops.filter(stop => who(stop.by) === "hand").flatMap(stop => {
    const mine = holding(stop.taskId, stop.sessionId, stop.at);
    return mine && within(mine.sentAt, window) ? [mine.taskId] : [];
  }));
  return { of: out.size, hits: hits.toSorted((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.taskId < b.taskId ? -1 : 1), stopped: stopped.size,
    idle: [...by(idle, one => one.sessionId).values()].flatMap(all => times(all, now)).filter(at => within(at, window)).length,
    outside: new Set(inWindow.map(sending => sending.taskId).filter(taskId => !out.has(taskId))).size };
}
