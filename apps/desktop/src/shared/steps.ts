/**
 * At which of the five steps the work stands, what each piece of it waits for, and which has waited too long (canvas board 55). Worked out from the
 * one row the service's list has of a Task: its page works the same step out from the whole of it (`stepsOf`, pages/task/model.ts), and a test holds
 * the two together. What the row does not say is not said here either.
 */
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { GoalMapTask } from "./goal-map";
import type { DayTurn } from "./team-day";
import { forThePerson } from "./waiting";

export type StepName = "写清" | "做" | "试" | "上线" | "真用过";
/** The steps work can stand at. What was used for real stands nowhere any more. */
export const stopsAt = ["写清", "做", "试", "上线"] as const satisfies readonly StepName[];

/**
 * What it waits for: to be given to somebody, taken by the one it was given to, its turn there, the work itself, the work to be handed over, to be made
 * again, tried, brought out, closed, really used, another Task; `check`: whoever gave it out by hand is to look at what came back; `unsure`: how the last Run ended is not known; `held`: something else holds it.
 */
export type Waits = "assign" | "take" | "turn" | "work" | "unsure" | "hand" | "again" | "try" | "release" | "close" | "use" | "check" | "task" | "held";

/** In the place of an identifier: the one who gives the others their work, where the service names nobody. */
export const LEAD = "leader";

export interface StandsAt {
  step: StepName;
  waits: Waits;
  /** Null: it is not told since when. */
  since: string | null;
  /** Whose turn it is: a Session, a role or an actor, by its identifier, or `LEAD`. Null: nobody is named. */
  by: string | null;
  /** Who had it before, or, of what is held or waits for another Task, who has it. Null: not told. */
  from: string | null;
  /** Who tried it, or used it, sent it back, and it was not handed over again yet. */
  back: boolean;
  /** Of `task`: the one it waits for. `over`: that one ended without what is waited for, so by itself this never goes on. */
  task?: { id: string; title: string | null; over: "cancelled" | "done" | null };
  /** Of `use`: when it was agreed for. Absent: agreed with nobody. */
  dueAt?: string;
  /** Of `held`: why. Of `turn`: which in the line it is. */
  why?: "basis" | "reworded" | "quota" | null;
  place?: number;
  /** It was given to a person by hand, and they have it. */
  person?: true;
}

type Row = Pick<LeaderWorkTask, "taskState" | "phase" | "currentRevisionId" | "owner" | "responsible" | "assignment" | "personalHandoff" | "sessionLine" | "liveUse" | "waitingTask" | "consumerAnswer" | "latestRun" | "delivery"
  | "pendingImpactCount" | "queueHold" | "dependencies" | "timing">;

/** Who does it, or did it last. */
function holderOf(row: Row): string | null {
  const { assignment, personalHandoff, sessionLine } = row;
  if (assignment && assignment.state !== "released") return assignment.targetKind === "owned" ? assignment.targetId : assignment.recipientActorId;
  if (personalHandoff && ["assigned", "accepted"].includes(personalHandoff.state)) return personalHandoff.recipientActorId ?? null;
  return sessionLine?.sessionId ?? null;
}

export function standsAt(row: Row): StandsAt {
  const { phase, delivery, responsible, taskState, timing } = row, holder = holderOf(row), owner = row.owner ?? null;
  const named = responsible.id ?? (responsible.kind === "leader" ? LEAD : null);
  // Handed over as the Task is written now, and what was said of it. An older one says nothing about it.
  const current = delivery?.taskRevisionId === row.currentRevisionId ? delivery : null, answer = current?.observationResult ?? null;
  const broke = ["failed", "interrupted"].includes(row.latestRun?.state ?? "") && !row.latestRun?.stopped;
  // The last that was said on the way, before a Run or something that holds it began a part of its own: "could not check it yet" sends nothing back.
  const tried = timing.rounds.at(-1)?.intervals.findLast(part => part.stage === "awaiting_acceptance" || part.stage === "rework");
  const returned = !!current && (!!row.consumerAnswer || answer === "failed" || answer === "notUsed" && (phase === "rework" || tried?.stage !== "awaiting_acceptance") || phase === "rework" && answer === "used" && !broke);
  const at = (step: StepName, waits: Waits, by: string | null, from: string | null = null, more: Partial<StandsAt> = {}): StandsAt =>
    ({ step, waits, since: timing.current.startedAt, by, from, back: returned && step === "做", ...more });

  const by = current?.observationActorId ?? null;
  switch (phase) {
    case "awaiting_acceptance": return at("试", "try", named, holder ?? owner);
    case "awaiting_release": return at("上线", "release", named, by);
    case "awaiting_close": return at("上线", "close", named, by);
    case "awaiting_live_use": return at("真用过", "use", named, by, row.liveUse ? { dueAt: row.liveUse.dueAt } : {});
    case "awaiting_prerequisite": {
      const task = row.waitingTask, state = task?.state;
      const over = state === "cancelled" || state === "done" ? state : null;
      return at("上线", "task", over && LEAD, by, task ? { task: { id: task.taskId, title: null, over } } : {});
    }
    case "rework": return at("做", "again", holder ?? named, returned ? by : null);
  }

  // Not told by the phase: a Turn may still be ending after it handed over, and what was handed over may be held. Then it stands where that is.
  const passed = current?.technicalResult === "passed" && !returned;
  const step: StepName = passed ? answer === "used" ? "上线" : "试" : taskState === "todo" ? "写清" : "做", before = returned ? by : null;
  if (row.personalHandoff?.reviewBy !== undefined && phase !== "running" && phase !== "unknown") return at(step, "check", named, before);
  if (phase === "blocked") {
    const unmet = row.dependencies.filter(each => !each.acceptanceSatisfied), ended = (each: { state: string }) => each.state === "cancelled" || each.state === "done" ? each.state : null;
    const on = unmet.find(ended) ?? unmet[0];
    if (on) return at(step, "task", ended(on) && LEAD, before ?? holder, { task: { id: on.taskId, title: on.title, over: ended(on) } });
    const reworded = [row.personalHandoff, row.assignment].some(each => each?.taskRevisionId && each.taskRevisionId !== row.currentRevisionId && each.state !== "released");
    return at(step, "held", named, before ?? holder, { why: row.pendingImpactCount ? "basis" : row.queueHold === "budget_exhausted" ? "quota" : reworded ? "reworded" : null });
  }
  if (step === "试") {
    const wait = timing.current.stage === "awaiting_acceptance" ? timing.current : tried;
    return at(step, "try", wait?.waitingFor.id ?? current?.consumer ?? owner, holder ?? owner, { since: wait?.startedAt ?? null });
  }
  if (step === "上线") return at(step, "close", LEAD, by);
  switch (phase) {
    case "unassigned": return at(step, "assign", LEAD, before);
    case "awaiting_assignment": return at(step, "take", holder ?? named, before);
    case "awaiting_delivery": return at(step, "hand", holder ?? named, before);
    case "running": return at(step, "work", holder ?? named, before);
    case "ready": {
      const line = row.sessionLine;
      // Nobody has it: begun, and given back since. Taken, it is for whoever took it to begin.
      return holder ? at(step, "turn", holder, before, line?.state === "queued" && line.position ? { place: line.position } : !row.assignment && row.personalHandoff ? { person: true } : {}) : at(step, "assign", LEAD, before);
    }
    default: return at(step, "unsure", holder ?? named, before);
  }
}

/** Half an hour to take up what is handed on: the one line for every place that says something waits too long. */
export const longWait = 30 * 60_000;

/** One that stands still (`useStops`). `taskId` null: it was at none; undefined: not read. */
export interface Stopped { id: string; memberId: string; since: string | null; taskId?: string | null }
export interface Known {
  /** What the goal map says of each Task. */
  map: ReadonlyMap<string, GoalMapTask>;
  /** The Tasks a decision or a question for the person is listed for. */
  carded: ReadonlySet<string>;
  /** The Tasks somebody else than who made them is at now. */
  tried: ReadonlySet<string>;
  today: string;
  dayOf: (at: string) => string;
}
export interface Item extends Omit<StandsAt, "step" | "waits"> {
  key: string;
  /** Null: no Task, or it is not known which. */
  taskId: string | null;
  title: string | null;
  step: StepName | null;
  /** `answer`: what somebody else was asked. */
  waits: Waits | "answer";
  /** Whom it waits for, as the service writes the name. Only where no identifier is given. */
  name?: string;
  /** It waits for the one signed in. */
  yours: boolean;
  /** Somebody is at it. */
  going: boolean;
  /** What it waits for will never come by itself. */
  over: boolean;
  stop?: Stopped;
}
export interface StepCount {
  name: (typeof stopsAt)[number];
  count: number;
  /** Since when the one longest there is there. Without those nobody was asked for. */
  since: string | null;
  /** Of `count`: not begun, and nobody was asked. */
  unasked: number;
  /** The longest of what waits too long is here. */
  worst: boolean;
}
export interface Flow {
  steps: StepCount[]; long: Item[]; fine: Item[];
  /** Handed on to nobody yet, or to be used on a day that has not come: only counted, and listed where its step is asked for. */
  rest: Item[];
  /** Sent back by who tried it. */ back: number;
  /** Handed over, and not used for real yet. */ toUse: number;
}

const byAge = (a: { since: string | null }, b: { since: string | null }): number => (a.since ?? "9999").localeCompare(b.since ?? "9999");
/** To be taken up by somebody: with nobody at it, it waits. The rest was taken up, or nobody can take it up yet. */
const takenUp: ReadonlySet<Item["waits"]> = new Set(["assign", "take", "hand", "again", "try", "release", "close", "check", "answer"]);
/** The half hour counts for it. */
export const toTakeUp = (item: Item): boolean => !item.stop && !item.going && (item.yours || takenUp.has(item.waits));

/** All open work, step by step, and what of it is handed on: what waited too long, then the rest, the longest first. */
export function flowOf(tasks: ReadonlyArray<{ id: string; title: string; at: StandsAt }>, stops: readonly Stopped[], known: Known, now: number): Flow {
  const stopped = new Map(stops.flatMap(stop => stop.taskId ? [[stop.taskId, stop] as const] : []));
  const items = tasks.map(({ id, title, at }): Item => {
    const place = known.map.get(id), stop = stopped.get(id);
    // `working` is of who makes it. That somebody tries it is seen from their Turns; whether somebody is bringing it out or closing it, from nothing.
    const making = at.step === "写清" || at.step === "做", going = at.waits === "work" || making && place?.working === true || at.waits === "try" && known.tried.has(id);
    // Given to nobody, and at work: a Session of a person's own took it.
    const item: Item = { ...at, by: going && at.waits === "assign" ? null : at.by, key: id, taskId: id, title, yours: false, going, over: !!at.task?.over };
    if (stop) return { ...item, stop, since: stop.since, going: false };
    if (known.carded.has(id) || place && forThePerson(place)) {
      // The map counts what is to be used from when it was handed over; it is the person's from the day agreed.
      return { ...item, yours: true, going: false, since: at.waits === "use" ? at.dueAt ?? null : place && forThePerson(place) ? place.since : null };
    }
    // Something was asked of somebody else on the way: the phase does not say so, the map does.
    if (place?.place === "waiting_other" && !place.waitingTaskId && place.waitingOn && !at.person && ["work", "turn", "hand", "again"].includes(at.waits)) return { ...item, waits: "answer", by: null, from: at.by, name: place.waitingOn, going: false, since: place.since };
    // Its day has to be over first; from then on it is counted from when it was to be used.
    return at.waits === "use" ? { ...item, since: at.dueAt ?? null } : item;
  });
  const open = new Set(tasks.map(task => task.id));
  const elsewhere = stops.filter(stop => !stop.taskId || !open.has(stop.taskId)).map((stop): Item =>
    ({ key: stop.id, taskId: stop.taskId ?? null, title: null, step: null, waits: "held", since: stop.since, by: null, from: null, back: false, yours: false, going: false, over: false, stop }));
  const past = (item: Item): boolean => !!item.since && now - Date.parse(item.since) > longWait;
  const late = (item: Item): boolean => !!item.stop || item.over || (item.waits === "use" && !item.yours ? !!item.since && known.dayOf(item.since) < known.today : past(item) && toTakeUp(item) && !unasked(item));
  const unasked = (item: Item): boolean => item.waits === "assign" && item.step === "写清" && !item.yours && !item.going;

  const long = items.filter(late).sort((a, b) => Number(!!b.over && !b.since) - Number(!!a.over && !a.since) || byAge(a, b));
  const worst = long.find(item => !item.yours && item.since && item.step !== "真用过")?.step;
  const others = items.filter(item => !late(item)).sort(byAge), listed = (item: Item): boolean => !unasked(item) && (item.waits !== "use" || item.yours);
  return {
    steps: stopsAt.map(name => {
      const here = items.filter(item => item.step === name), asked = here.filter(item => !unasked(item));
      return { name, count: here.length, since: asked.filter(item => item.since).sort(byAge)[0]?.since ?? null, unasked: here.length - asked.length, worst: name === worst };
    }),
    long: [...elsewhere.sort(byAge), ...long],
    fine: others.filter(listed), rest: others.filter(item => !listed(item)),
    back: items.filter(item => item.back).length,
    toUse: items.filter(item => item.waits === "use").length,
  };
}

/** The Tasks that are being tried: a Turn about one goes on in another Session than the one it was made in. `works`: whether that Session is at work. */
export function triedNow(tasks: ReadonlyArray<{ id: string; at: StandsAt }>, turns: readonly DayTurn[], works: (sessionId: string) => boolean): Set<string> {
  const makers = new Map(tasks.flatMap(({ id, at }) => at.waits === "try" ? [[id, at.from] as const] : []));
  return new Set(turns.flatMap(turn => turn.taskId && turn.to === null && !turn.waits && makers.has(turn.taskId) && makers.get(turn.taskId) !== turn.sessionId && works(turn.sessionId) ? [turn.taskId] : []));
}
