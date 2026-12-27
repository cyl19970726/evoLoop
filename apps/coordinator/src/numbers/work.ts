// Which work that was sent out stood still (docs/architecture/contracts.md, 改前改后的数).
import type { NumbersWindow, SessionStall, SessionTurn, WorkRecorded, WorkStep } from "@evoloop/adapter-postgres/numbers";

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
/** Steps of one moment, in the order in which work goes. */
const ORDER = { lined: 0, dispatched: 1, delivered: 2, sentBack: 3, unlined: 4, released: 5, closed: 6 } as const;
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
      if (step.kind === "lined" || step.kind === "dispatched") {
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

/** What closed the Session: a Turn that failed, or whose end nobody knows. */
const closedBy = (turn: SessionTurn, stall: SessionStall, at: string, until: string | null): Stood => {
  // A Turn that was stopped and failed by itself failed by itself; one stopped after it already stood was not what stood it still.
  const stoppedBy = !turn.category && turn.stopped && turn.stopped.at <= at ? turn.stopped.by : null;
  return { sessionId: stall.sessionId, taskId: turn.taskId, at, until, stoppedBy,
    cause: turn.category ?? (stoppedBy ? "stopped" : turn.state === "unknown" || stall.cause === "message_unknown" ? "outcome_unknown" : "unread") };
};

/**
 * `turns`: its Session's, the oldest first. Null: it did not stand still. A message that waits long enough is written down as a stall whatever the Session does
 * meanwhile; the Session stands only where no Turn of its own runs.
 */
export function stood(stall: SessionStall, turns: readonly SessionTurn[], now: string): Stood | null {
  const nothing = (at: string, until: string | null): Stood => ({ sessionId: stall.sessionId, taskId: null, cause: stall.cause, at, until, stoppedBy: null });
  if (stall.cause === "idle_queue") return { ...nothing(stall.from, stall.until), ...(stall.nextTaskId ? { taskId: stall.nextTaskId, cause: "not_started" } : {}) };
  if (stall.cause === "recovery_blocked" || stall.cause === "message_unknown") {
    const turn = turns.find(turn => turn.id === stall.sourceId);
    return turn ? closedBy(turn, stall, stall.from, stall.until) : nothing(stall.from, stall.until);
  }
  let at = stall.from, last: SessionTurn | null = null;
  const from = (until: string | null) => last && last.state !== "completed" ? closedBy(last, stall, at, until) : nothing(at, until);
  for (const turn of turns) {
    if (turn.until !== null && turn.until <= stall.from) continue;
    if (stall.until !== null && turn.from >= stall.until) break;
    if (turn.from > at && lasts(at, turn.from)) return from(turn.from);
    if (turn.until === null) return null;
    if (turn.until > at) { at = turn.until; last = turn; }
  }
  return lasts(at, stall.until ?? now) ? from(stall.until) : null;
}

export function stalledWork(work: Pick<WorkRecorded, "steps" | "stalls" | "turns" | "startFailures">, window: NumbersWindow, now: string, byHand: (actorId: string) => boolean): StalledWork {
  const { sent, held } = inHand(work.steps), heldOf = by(held, mine => mine.taskId), turnsOf = by(work.turns.toSorted((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : 0), turn => turn.sessionId);
  const inWindow = sent.filter(sending => within(sending.at, window));
  const out = new Set(inWindow.filter(sending => sending.session).map(sending => sending.taskId));
  const holding = (taskId: string | null, sessionId: string, at: string) =>
    taskId === null ? undefined : heldOf.get(taskId)?.find(mine => mine.to === sessionId && mine.from <= at && (mine.until === null || at < mine.until));
  const found = new Map<string, Array<Stood & { mine: Held }>>();
  let idle = 0;
  const add = (one: Stood, isStall: boolean) => {
    if (one.stoppedBy !== null && byHand(one.stoppedBy) || !lasts(one.at, one.until ?? now)) return;
    const mine = holding(one.taskId, one.sessionId, one.at);
    if (!mine) { if (isStall && within(one.at, window)) idle++; return; }
    // As long as it was in hand: given to somebody else after a minute, it stood for a minute.
    const until = earlier(one.until, mine.until);
    if (within(mine.sentAt, window) && lasts(one.at, until ?? now)) (found.get(mine.taskId) ?? found.set(mine.taskId, []).get(mine.taskId)!).push({ ...one, until, mine });
  };
  for (const stall of work.stalls) { const one = stood(stall, turnsOf.get(stall.sessionId) ?? [], now); if (one) add(one, true); }
  // A start that failed: until the Task did start.
  for (const failure of work.startFailures) add({ ...failure, at: failure.from, stoppedBy: null }, false);
  const hits = [...found].map(([taskId, all]): StalledTask => {
    // Two records of one moment are one time: a start that failed closes the Session as well.
    let times = 0, end = "";
    for (const one of all.toSorted((a, b) => a.at < b.at ? -1 : 1)) { if (one.at >= end) times++; end = [end, one.until ?? now].toSorted().at(-1)!; }
    // Sent out twice in the window it is one Task, shown by its last sending that stood still.
    const last = all.toSorted((a, b) => a.mine.sentAt < b.mine.sentAt ? 1 : -1)[0]!;
    return { taskId, at: last.mine.sentAt, sessionId: last.sessionId, causes: [...new Set(all.map(one => one.cause))], times, open: all.some(one => one.until === null) };
  });
  const stopped = new Set(work.turns.filter(turn => turn.stopped && byHand(turn.stopped.by)).flatMap(turn => {
    const mine = holding(turn.taskId, turn.sessionId, turn.stopped!.at);
    return mine && within(mine.sentAt, window) ? [mine.taskId] : [];
  }));
  return { of: out.size, hits: hits.toSorted((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.taskId < b.taskId ? -1 : 1), stopped: stopped.size, idle,
    outside: new Set(inWindow.map(sending => sending.taskId).filter(taskId => !out.has(taskId))).size };
}
