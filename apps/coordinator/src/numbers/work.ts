// Which work that was sent out stood still (docs/architecture/contracts.md, 改前改后的数).
import type { NumbersWindow, SessionStall, StartFailure, WorkRecorded, WorkStep } from "@evoloop/adapter-postgres/numbers";

/** One time a Task was sent out, and one stretch of it in a Session's hands: from when until when; null: it still is. */
interface Held { taskId: string; sentAt: string; sessionId: string | null; from: string; to: string | null }
export interface StalledTask { taskId: string; at: string; sessionId: string | null; causes: string[]; open: boolean }
export interface StalledWork {
  /** Tasks sent out in the window, also those that never got a Turn. */
  of: number;
  /** Of these, the ones that stood still while in hand, newest first. */
  hits: StalledTask[];
  /** How often in the window a Session stood still with no work in hand. */
  idle: number;
}

/** Steps of one moment, in the order in which work goes. */
const ORDER = { dispatched: 0, delivered: 1, sentBack: 2, released: 3, closed: 4 } as const;
const within = (at: string, window: NumbersWindow) => at >= window.from && at < window.to;

/**
 * In whose hands each Task was. It is sent out once more only when nobody has it, or somebody else gets it: a confirmation and a started Run each write another
 * record of the same sending. Handed in, it is in nobody's hands; sent back, it is in the same ones again, and still the same sending.
 */
export function inHand(steps: readonly WorkStep[]): { sent: Array<{ taskId: string; at: string }>; held: Held[] } {
  const byTask = new Map<string, WorkStep[]>(), sent: Array<{ taskId: string; at: string }> = [], held: Held[] = [];
  for (const step of steps) (byTask.get(step.taskId) ?? byTask.set(step.taskId, []).get(step.taskId)!).push(step);
  for (const [taskId, mine] of byTask) {
    let now: Held | null = null, before: Held | null = null;
    const put = (at: string) => { if (now) { held.push({ ...now, to: at }); before = now; now = null; } };
    for (const step of mine.toSorted((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : ORDER[a.kind] - ORDER[b.kind])) {
      if (step.kind === "dispatched") {
        if ((now as Held | null)?.sessionId === step.sessionId) continue;
        put(step.at);
        sent.push({ taskId, at: step.at });
        now = { taskId, sentAt: step.at, sessionId: step.sessionId, from: step.at, to: null };
      } else if (step.kind === "sentBack") {
        if (!now && before) now = { ...before as Held, from: step.at, to: null };
      } else {
        put(step.at);
        if (step.kind !== "delivered") before = null;
      }
    }
    if (now) held.push(now);
  }
  return { sent, held };
}

const during = (held: Held, stall: SessionStall) => held.sessionId === stall.sessionId && (held.to === null || stall.from < held.to) && (stall.to === null || stall.to > held.from);

export function stalledWork(work: Pick<WorkRecorded, "steps" | "stalls" | "startFailures">, window: NumbersWindow): StalledWork {
  const { sent, held } = inHand(work.steps), out = sent.filter(sending => within(sending.at, window));
  const found = new Map<string, StalledTask>();
  const add = (taskId: string, at: string, sessionId: string | null, cause: string, open: boolean) => {
    const saved = found.get(taskId);
    // Sent out twice in the window it is one Task, shown by its last sending that stood still.
    const last = !saved || at >= saved.at ? { at, sessionId } : { at: saved.at, sessionId: saved.sessionId };
    found.set(taskId, { taskId, ...last, causes: [...new Set([...saved?.causes ?? [], cause])], open: open || !!saved?.open });
  };
  for (const mine of held) if (within(mine.sentAt, window)) for (const stall of work.stalls)
    if (during(mine, stall)) add(mine.taskId, mine.sentAt, mine.sessionId, stall.cause, stall.to === null && mine.to === null);
  for (const failure of work.startFailures) {
    const sending = sendingOf(failure, sent);
    if (sending && within(sending.at, window)) add(failure.taskId, sending.at, failure.sessionId, failure.cause, false);
  }
  return { of: new Set(out.map(sending => sending.taskId)).size, hits: [...found.values()].toSorted((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : a.taskId < b.taskId ? -1 : 1),
    idle: work.stalls.filter(stall => within(stall.from, window) && !held.some(mine => during(mine, stall))).length };
}
/** The sending a failed start belongs to: the last one before it. */
const sendingOf = (failure: StartFailure, sent: ReadonlyArray<{ taskId: string; at: string }>) =>
  sent.filter(sending => sending.taskId === failure.taskId && sending.at <= failure.at).toSorted((a, b) => a.at < b.at ? 1 : -1)[0];
