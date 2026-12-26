/**
 * At which of the five steps the work stands, what each piece of it waits for, and which has waited too long (canvas board 55). Worked out from the
 * one row the service's list has of a Task: its page works the same step out from the whole of it (`stepsOf`, pages/task/model.ts), and a test holds
 * the two together. What the row does not say is not said here either.
 */
import type { AcceptancePrecondition } from "@evoloop/contracts/acceptance-convention";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { GoalMapTask } from "./goal-map";
import type { TeamMember } from "./team";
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
  /**
   * Of `task`: the one it waits for. `over`: that one ended without what is waited for, so by itself this never goes on. `then`: who is to try this
   * one once that is over; only of what was handed over and is written down as waiting for the other before it is tried.
   */
  task?: { id: string; title: string | null; over: "cancelled" | "done" | null; then?: string | null };
  /** Of `use`: when it was agreed for. Absent: agreed with nobody. */
  dueAt?: string;
  /** Of `held`: why; the last are what has to be done before it can be tried. Of `again`: `unsound`, found good though its check had failed. Of `turn`: which in the line it is. */
  why?: "unsound" | "basis" | "reworded" | "quota" | Exclude<AcceptancePrecondition, "none"> | null;
  place?: number;
  /** It was given to a person by hand, and they have it. */
  person?: true;
}

type Row = Pick<LeaderWorkTask, "taskState" | "phase" | "currentRevisionId" | "owner" | "responsible" | "assignment" | "personalHandoff" | "sessionLine" | "liveUse" | "waitingTask" | "consumerAnswer" | "latestRun" | "delivery" | "flowSteps" | "acceptanceConvention"
  | "pendingImpactCount" | "queueHold" | "dependencies" | "timing">;

/** Who does it, or did it last. `person`: it was given to them by hand; whatever Session had it before gave it back first. */
function holderOf(row: Row): { holder: string | null; person: boolean } {
  const { assignment, personalHandoff, sessionLine } = row;
  if (assignment && assignment.state !== "released") return { holder: assignment.targetKind === "owned" ? assignment.targetId : assignment.recipientActorId, person: false };
  if (personalHandoff && ["assigned", "accepted"].includes(personalHandoff.state)) return { holder: personalHandoff.recipientActorId ?? null, person: true };
  return { holder: sessionLine?.sessionId ?? null, person: false };
}

export function standsAt(row: Row): StandsAt {
  const { phase, delivery, responsible, taskState, timing } = row, { holder, person } = holderOf(row), owner = row.owner ?? null;
  const named = responsible.id ?? (responsible.kind === "leader" ? LEAD : null);
  // Handed over as the Task is written now, and what was said of it. An older one says nothing about it.
  const current = delivery?.taskRevisionId === row.currentRevisionId ? delivery : null, answer = current?.observationResult ?? null;
  const broke = ["failed", "interrupted"].includes(row.latestRun?.state ?? "") && !row.latestRun?.stopped;
  // The last that was said on the way, before a Run or something that holds it began a part of its own: "could not check it yet" sends nothing back.
  const intervals = timing.rounds.at(-1)?.intervals ?? [], tried = intervals.findLast(part => part.stage === "awaiting_acceptance" || part.stage === "rework");
  const returned = !!current && (!!row.consumerAnswer || answer === "failed" || answer === "notUsed" && (phase === "rework" || tried?.stage !== "awaiting_acceptance") || phase === "rework" && answer === "used" && !broke);
  const at = (step: StepName, waits: Waits, by: string | null, from: string | null = null, more: Partial<StandsAt> = {}): StandsAt =>
    ({ step, waits, since: timing.current.startedAt, by, from, back: returned && step === "做", ...person && by === holder && { person }, ...more });

  // Who said last what it goes by. Somebody else may have said something after who was asked: that settles nothing. Bad in real use, by whom is not told.
  const last = current?.observationActorId ?? null, asked = current?.consumer ?? null;
  const by = answer === "used" ? last : asked, sender = row.consumerAnswer ? asked ?? last : answer === "used" ? null : last;
  // To be made again though it was found good: its check had failed, and that can never be closed.
  if (current?.technicalResult === "failed" && ["awaiting_acceptance", "awaiting_release", "awaiting_close", "awaiting_prerequisite"].includes(phase)) return at("做", "again", holder ?? owner, null, { why: "unsound" });
  switch (phase) {
    case "awaiting_acceptance": {
      const { kind, id } = responsible, before = row.acceptanceConvention?.readiness === "waiting_precondition" ? row.acceptanceConvention.acceptancePrecondition : null;
      if (kind === "task" && id) return at("试", "task", null, holder ?? owner, { task: { id, title: null, over: null, then: asked ?? owner } });
      if (before && before !== "none") return at("试", "held", owner, holder ?? owner, { why: before });
      return kind === "publisher" ? at("试", "held", named, holder ?? owner, { why: "release" }) : at("试", "try", named, holder ?? owner);
    }
    case "awaiting_release": return at("上线", "release", named, by);
    case "awaiting_close": return at("上线", "close", named, by);
    case "awaiting_live_use": return at("真用过", "use", named, by, row.liveUse ? { dueAt: row.liveUse.dueAt } : {});
    case "awaiting_prerequisite": {
      // Once that one is over the service has it as waiting to be closed.
      const task = row.waitingTask;
      return at("上线", "task", null, by, task ? { task: { id: task.taskId, title: null, over: null } } : {});
    }
    case "rework": {
      // Real use is not on the time line: it still stands where it was accepted then. What was said by who was asked is there, also under what others said later.
      const since = timing.current.stage === "rework" ? timing.current.startedAt : row.consumerAnswer ? intervals.findLast(part => part.stage === "rework")?.startedAt ?? null : null;
      return at("做", "again", holder ?? named, returned ? sender : null, { since });
    }
  }

  // Not told by the phase: a Turn may still be ending after it handed over, and what was handed over may be held. Then it stands where that is.
  const passed = current?.technicalResult === "passed" && !returned;
  const accepted = row.flowSteps?.length ? row.flowSteps.every(each => !each.required || each.state === "passed") : answer === "used" && (!asked || last === asked);
  const step: StepName = passed ? accepted ? "上线" : "试" : taskState === "todo" ? "写清" : "做", before = returned ? sender : null;
  if (row.personalHandoff?.reviewBy !== undefined && phase !== "running" && phase !== "unknown") return at(step, "check", named, row.personalHandoff.recipientActorId ?? null);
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
      return holder ? at(step, "turn", holder, before, line?.state === "queued" && line.position ? { place: line.position } : {}) : at(step, "assign", LEAD, before);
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
  /** The Tasks somebody else than who made them is at now, and those who has them is at (`atNow`). */
  tried: ReadonlySet<string>;
  made: ReadonlySet<string>;
  /** Whether that Session is known to rest. */
  idle: (id: string) => boolean;
  today: string;
  dayOf: (at: string) => string;
}
export interface Item extends Omit<StandsAt, "step" | "waits"> {
  key: string;
  /** Null: no Task, or it is not known which. */
  taskId: string | null;
  title: string | null;
  step: StepName | null;
  /** `answer`: what somebody else was asked; whom, the goal map says. */
  waits: Waits | "answer";
  /** It waits for the one signed in. `asked`: something was put to them on the way, whatever it waits for besides. */
  yours: boolean;
  asked?: true;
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

/** Before it is tried it was to wait for another Task. That one is over: now it waits for who is to try it, or, dropped, for the lead. */
function onceOver({ since, task }: StandsAt, map: Known["map"]): Partial<StandsAt> {
  const other = task?.then !== undefined ? map.get(task.id) : undefined;
  if (!task || !other) return {};
  if (other.place === "cancelled") return { by: LEAD, task: { ...task, over: "cancelled" } };
  if (!other.closed && other.place !== "used" && other.place !== "handed_over") return {};
  return { waits: "try", by: task.then ?? null, task: undefined, since: since && other.since ? since > other.since ? since : other.since : null };
}

/** All open work, step by step, and what of it is handed on: what waited too long, then the rest, the longest first. */
export function flowOf(tasks: ReadonlyArray<{ id: string; title: string; at: StandsAt }>, stops: readonly Stopped[], known: Known, now: number): Flow {
  // The one longest at a stand is on the line of its Task; another at the same Task has a line of its own.
  const stopped = new Map<string, Stopped>(), besides: Stopped[] = [];
  for (const stop of [...stops].sort(byAge)) if (!stop.taskId || stopped.has(stop.taskId)) besides.push(stop); else stopped.set(stop.taskId, stop);
  const items = tasks.map(({ id, title, at: row }): Item => {
    const place = known.map.get(id), stop = stopped.get(id), at = { ...row, ...onceOver(row, known.map) };
    // `working` is of who makes it, and was read when the Task last changed: a Turn begins and ends without that. Whether somebody is bringing it out
    // or closing it is told by nothing. The map has a Run whose end is not known down as at work, too.
    const making = (at.step === "写清" || at.step === "做") && (known.made.has(id) || place?.working === true && at.waits !== "unsure" && !(at.by && known.idle(at.by)));
    const going = at.waits === "work" || making || at.waits === "try" && known.tried.has(id);
    // Given to nobody, and at work: a Session of a person's own took it.
    const item: Item = { ...at, by: going && at.waits === "assign" ? null : at.by, key: id, taskId: id, title, yours: false, going, over: !!at.task?.over };
    if (stop) return { ...item, stop, since: stop.since, going: false };
    if (known.carded.has(id) || place && forThePerson(place)) {
      // The map counts what is to be used from when it was handed over; it is the person's from the day agreed.
      return { ...item, yours: true, ...known.carded.has(id) && { asked: true }, going: false, since: at.waits === "use" ? at.dueAt ?? null : place && forThePerson(place) ? place.since : null };
    }
    // Something was asked of somebody else on the way: the phase does not say so, the map does.
    if (place?.place === "waiting_other" && !place.waitingTaskId && place.waitingOn && !at.person && at.why !== "unsound" && ["work", "turn", "hand", "again"].includes(at.waits)) return { ...item, waits: "answer", by: null, from: at.by, going: false, since: place.since };
    // Its day has to be over first; from then on it is counted from when it was to be used.
    return at.waits === "use" ? { ...item, since: at.dueAt ?? null } : item;
  });
  const lineOf = new Map(items.map(item => [item.taskId, item]));
  const elsewhere = besides.concat([...stopped.values()].filter(stop => !lineOf.has(stop.taskId!))).map((stop): Item => {
    const same = stop.taskId ? lineOf.get(stop.taskId) : undefined;
    return { key: stop.id, taskId: stop.taskId ?? null, title: same?.title ?? null, step: same?.step ?? null, waits: "held", since: stop.since, by: null, from: null, back: false, yours: false, going: false, over: false, stop };
  });
  const past = (item: Item): boolean => !!item.since && now - Date.parse(item.since) > longWait;
  const late = (item: Item): boolean => !!item.stop || item.over || (item.waits === "use" && !item.yours ? !!item.since && known.dayOf(item.since) < known.today : past(item) && toTakeUp(item) && !unasked(item));
  const unasked = (item: Item): boolean => item.waits === "assign" && item.step === "写清" && !item.yours && !item.going;

  const long = [...items.filter(late), ...elsewhere.filter(item => item.step)].sort((a, b) => Number(!!b.over && !b.since) - Number(!!a.over && !a.since) || byAge(a, b));
  const worst = long.find(item => !item.yours && item.since && item.step !== "真用过")?.step;
  const others = items.filter(item => !late(item)).sort(byAge), listed = (item: Item): boolean => !unasked(item) && (item.waits !== "use" || item.yours);
  return {
    steps: stopsAt.map(name => {
      const here = items.filter(item => item.step === name), asked = here.filter(item => !unasked(item));
      return { name, count: here.length, since: asked.filter(item => item.since).sort(byAge)[0]?.since ?? null, unasked: here.length - asked.length, worst: name === worst };
    }),
    long: [...elsewhere.filter(item => !item.step).sort(byAge), ...long],
    fine: others.filter(listed), rest: others.filter(item => !listed(item)),
    back: items.filter(item => item.back).length,
    toUse: items.filter(item => item.waits === "use").length,
  };
}

/** Who is at what, by the Turns of the day that have no end: the Tasks who has them is at, and those another tries than who made them. */
export function atNow(tasks: ReadonlyArray<{ id: string; at: StandsAt }>, turns: readonly DayTurn[], members: ReadonlyArray<Pick<TeamMember, "id" | "roleId" | "sessionId" | "sessionIds" | "state">>): Pick<Known, "tried" | "made" | "idle"> {
  const memberOf = (id: string | null) => members.find(member => id !== null && member.sessionIds.includes(id)), at = new Map(tasks.map(task => [task.id, task.at]));
  const tried = new Set<string>(), made = new Set<string>();
  for (const { taskId, sessionId, to, waits } of turns) {
    const task = taskId ? at.get(taskId) : undefined, who = memberOf(sessionId);
    // The state is the one of the Session it is talked to in; another of its Sessions is at work while its Turn has no end.
    if (!taskId || !task || to !== null || waits || who && who.sessionId === sessionId && who.state !== "working") continue;
    const of = (id: string | null) => !!id && (id === sessionId || !!who && (who.roleId === id || memberOf(id) === who));
    // Also what was to wait for another Task before it is tried: that one may be over (`onceOver`).
    if (task.waits !== "try" && task.task?.then === undefined) { if (of(task.by)) made.add(taskId); }
    // One outside the team is somebody else only where it is known that one of the team made it.
    else if (who ? !of(task.from) : !!memberOf(task.from)) tried.add(taskId);
  }
  return { tried, made, idle: id => { const who = memberOf(id); return !!who && who.sessionId === id && who.state === "idle"; } };
}
