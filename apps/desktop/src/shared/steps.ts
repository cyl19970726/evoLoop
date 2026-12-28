/**
 * At which of the five steps the work stands, what each piece of it waits for, and which has waited too long (canvas board 55). Worked out from the
 * one row the service's list has of a Task: its page works the same step out from the whole of it (`stepsOf`, pages/task/model.ts), and a test holds
 * the two together. What the row does not say is not said here either.
 */
import type { AcceptancePrecondition } from "@evoloop/contracts/acceptance-convention";
import { cameToNothing, goesOn, somebodyHas, wasSentBack } from "@evoloop/contracts/came-to-nothing";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { GoalMap, GoalMapTask } from "./goal-map";
import type { TeamMember } from "./team";
import type { DayTurn } from "./team-day";
import { forThePerson, stopWords } from "./waiting";

export type StepName = "写清" | "做" | "试" | "上线" | "真用过";
/** The steps work can stand at. What was used for real stands nowhere any more. */
export const stopsAt = ["写清", "做", "试", "上线"] as const satisfies readonly StepName[];

/**
 * What it waits for: to be given to somebody, taken by the one it was given to, its turn there, the work itself, the work to be handed over, to be made
 * again, tried, brought out, closed, really used, another Task; `lead`: a Session of a person's own left it, and the lead is to say what becomes of it; `check`: whoever gave it out by hand is to look at what came back; `unsure`: how the last Run ended is not known; `held`: something else holds it.
 */
export type Waits = "assign" | "take" | "turn" | "work" | "unsure" | "hand" | "again" | "lead" | "try" | "release" | "close" | "use" | "check" | "task" | "held";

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
  /** While it is being made: who has it, where that is not whose turn it is (`by`): it is held, or waits for another Task. */
  has?: string;
  /** Who tried it, or used it, sent it back, and it was not handed over again yet. */
  back: boolean;
  /** Of `写清`: work on it was begun, and nobody has it any more. */
  begun?: true;
  /** Of `task`: the one it waits for. `over`: that one ended without what is waited for, so by itself this never goes on. */
  task?: { id: string; title: string | null; over: "cancelled" | "done" | null };
  /** Of `use`: when it was agreed for. Absent: agreed with nobody. */
  dueAt?: string;
  /**
   * Of `held`: why. `ended`: it was to wait for another Task before it was tried, and that one is over; the last are what has to be done before it
   * can be tried. Of `again`: `unsound`, its check failed; `redo`, it is not told why. Of `lead`: why it was left. Of `turn`: which in the line it is.
   */
  why?: "unsound" | "redo" | "merged" | "stuck" | "ended" | "basis" | "reworded" | "quota" | Exclude<AcceptancePrecondition, "none"> | null;
  place?: number;
  /** The service's list has nobody it is given to. See `sessionHasIt`. */
  unheld?: true;
  /** It was given to a person by hand, and they have it. */
  person?: true;
  /** Of `try`: the service names somebody else in the place of who was asked to. The name the goal map has for it is not that of `by`. */
  misnamed?: true;
}

type Row = Pick<LeaderWorkTask, "taskState" | "phase" | "currentRevisionId" | "owner" | "responsible" | "assignment" | "personalHandoff" | "sessionLine" | "liveUse" | "waitingTask" | "consumerAnswer" | "sentBack" | "ownSessionLeft" | "latestRun" | "delivery" | "flowSteps" | "acceptanceConvention"
  | "pendingImpactCount" | "queueHold" | "dependencies" | "timing">;

/** Null where either is not told. */
const later = (a: string | null, b: string | null): string | null => a && b ? Date.parse(a) > Date.parse(b) ? a : b : null;
/** Who does it, or did it last. `person`: it was given to them by hand; whatever Session had it before gave it back first. */
function holderOf(row: Row): { holder: string | null; person: boolean } {
  const { assignment, personalHandoff, sessionLine } = row;
  if (assignment && assignment.state !== "released") return { holder: assignment.targetKind === "owned" ? assignment.targetId : assignment.recipientActorId, person: false };
  if (personalHandoff && ["assigned", "accepted"].includes(personalHandoff.state)) return { holder: personalHandoff.recipientActorId ?? null, person: true };
  return { holder: sessionLine?.sessionId ?? null, person: false };
}

export function standsAt(row: Row): StandsAt {
  const { phase, delivery, responsible, taskState, timing } = row, { holder, person } = holderOf(row), had = somebodyHas(row), owner = row.owner ?? null;
  const named = responsible.id ?? (responsible.kind === "leader" ? LEAD : null);
  // Handed over as the Task is written now, and what was said of it. An older one says nothing about it.
  const current = delivery?.taskRevisionId === row.currentRevisionId ? delivery : null, answer = current?.observationResult ?? null;
  // The last that was said on the way, before a Run or something that holds it began a part of its own: "could not check it yet" sends nothing back.
  const intervals = timing.rounds.at(-1)?.intervals ?? [], tried = intervals.findLast(part => part.stage === "awaiting_acceptance" || part.stage === "rework");
  const flow = row.flowSteps?.filter(each => each.required) ?? [], turned = flow.find(each => ["failed", "changes", "reject"].includes(each.state));
  // Whether it was sent back, and why it came to nothing where it was not, the goal map asks in the same words.
  const returned = wasSentBack(row), nothing = cameToNothing(row), because = returned ? null : nothing === "check" ? "unsound" as const : nothing === "redo" ? "redo" as const : null;
  const at = (step: StepName, waits: Waits, by: string | null, from: string | null = null, more: Partial<StandsAt> = {}): StandsAt =>
    ({ step, waits, since: timing.current.startedAt, by, from, back: returned && step === "做", ...(step === "写清" || step === "做") && holder !== null && holder !== by && { has: holder }, ...person && by === holder && { person }, ...holder === null && !person && (!row.assignment || row.assignment.state === "released") && { unheld: true as const }, ...more });

  // Who said last what it goes by. Somebody else may have said something after who was asked: that settles nothing. Bad in real use, by whom is not told.
  const last = current?.observationActorId ?? null, asked = current?.consumer ?? null;
  const by = answer === "used" ? last : asked, sender = turned ? turned.actorId : row.consumerAnswer ? asked ?? last : answer === "used" ? null : last;
  // To be made again though it was found good: its check had failed, and that can never be closed.
  if (current?.technicalResult === "failed" && ["awaiting_acceptance", "awaiting_release", "awaiting_close", "awaiting_prerequisite"].includes(phase)) return at("做", "again", holder ?? owner, null, { why: "unsound" });
  // Handed over. `wait`: that part of the time line; `next`: whom it is said to wait for.
  const toTry = (wait: Pick<typeof timing.current, "startedAt" | "waitingFor"> | undefined, next: { kind: string; id: string | null }): StandsAt => {
    const from = holder ?? owner, since = wait?.startedAt ?? null, other = [wait?.waitingFor, next].find(each => each?.kind === "task" && each.id)?.id;
    if (other) return at("试", "task", null, from, { since, task: { id: other, title: null, over: null } });
    const convention = row.acceptanceConvention, before = convention?.readiness === "waiting_precondition" ? convention.acceptancePrecondition : null;
    if (before && before !== "none") return at("试", "held", owner, from, { since, why: before });
    if (next.kind === "publisher") return at("试", "held", next.id, from, { since, why: "release" });
    // The service has the lead there, without a name, once the Task it was to wait for is over: done or dropped, and since when, it does not say.
    const ended = wait?.waitingFor.kind === "leader" && wait.waitingFor.id === null, marked = convention?.preconditionMark?.markedAt;
    if (ended && !next.id) return at("试", "held", LEAD, from, { since: null, why: "ended" });
    // Whom it is said to wait for may be the role that made it, or whoever the lead wrote down on it: it is for who was asked to try it, or nobody was.
    // A Flow asks for more than one, and says itself whose step it is.
    const made = next.id !== null && (next.id === owner || next.id === holder), who = flow.length ? made ? asked : next.id : asked ?? (next.kind === "consumer" && !made ? next.id : null);
    // A step of a Flow also says in which Session it is waited for.
    const session = flow.find(each => each.state === "waiting" && each.actorId === who)?.sessionId;
    return at("试", "try", session ?? who, from, { since: ended ? null : marked ? later(since, marked) : since, ...who !== null && (who !== next.id || !current) && { misnamed: true as const } });
  };
  if (nothing === "merged" || nothing === "stuck") return at("做", "lead", LEAD, null, { since: row.ownSessionLeft!.at, why: nothing });
  switch (phase) {
    case "awaiting_acceptance": return toTry(timing.current, { kind: responsible.kind, id: named });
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
      return at("做", "again", holder ?? named, returned ? sender : null, { since, ...because && { why: because } });
    }
  }

  // Not told by the phase: a Turn may still be ending after it handed over, and what was handed over may be held. Then it stands where that is.
  const passed = current?.technicalResult === "passed" && !returned;
  const accepted = flow.length ? flow.every(each => each.state === "passed") : answer === "used" && (!asked || last === asked);
  const step: StepName = passed ? accepted ? "上线" : "试" : taskState === "todo" ? "写清" : "做", before = returned ? sender : null;
  // Begun or not, what nobody has is still to be given to somebody. What was sent back stays where it is to be done again: that is where it was sent.
  const free = step === "做" && !returned, given: StepName = free ? "写清" : step, begun = { ...free && { begun: true as const } };
  const inLine = (line: NonNullable<Row["sessionLine"]>, by: string | null = line.sessionId): StandsAt => at(step, "turn", by, before, line.state === "queued" && line.position ? { place: line.position } : {});
  if (row.personalHandoff?.reviewBy !== undefined && phase !== "running" && phase !== "unknown") return at(step, "check", named, row.personalHandoff.recipientActorId ?? null);
  if (phase === "blocked") {
    const unmet = row.dependencies.filter(each => !each.acceptanceSatisfied), ended = (each: { state: string }) => each.state === "cancelled" || each.state === "done" ? each.state : null;
    const on = unmet.find(ended) ?? unmet[0];
    if (on) return at(had ? step : given, "task", ended(on) && LEAD, before ?? holder, { task: { id: on.taskId, title: on.title, over: ended(on) }, ...!had && begun });
    const reworded = [row.personalHandoff, row.assignment].some(each => each?.taskRevisionId && each.taskRevisionId !== row.currentRevisionId && each.state !== "released");
    return at(had ? step : given, "held", named, before ?? holder, { ...!had && begun, why: row.pendingImpactCount ? "basis" : row.queueHold === "budget_exhausted" ? "quota" : reworded ? "reworded" : null });
  }
  if (step === "试") {
    const wait = timing.current.stage === "awaiting_acceptance" ? timing.current : tried;
    const on = wait?.waitingFor;
    return toTry(wait, on?.id && on.kind !== "consumer" ? { kind: "else", id: on.id } : { kind: "consumer", id: on?.id ?? asked });
  }
  if (step === "上线") return at(step, "close", LEAD, by);
  // Stopped, whoever had it: theirs until it is taken back.
  if (nothing === "broke") return at("做", "again", holder, before);
  switch (phase) {
    // In a line it was given to somebody, before anything else says so; held there, it does not begin by itself.
    case "unassigned": return row.sessionLine && goesOn(row) ? inLine(row.sessionLine) : at(given, "assign", LEAD, before, begun);
    case "awaiting_assignment": return at(step, "take", holder ?? named, before);
    case "awaiting_delivery": return at(step, "hand", holder ?? named, before);
    case "running": return at(step, "work", holder ?? named, before);
    // Nobody has it: begun, and given back since. Taken, it is for whoever took it to begin.
    case "ready": return row.sessionLine ? inLine(row.sessionLine, holder) : had ? at(step, "turn", holder, before) : at(given, "assign", LEAD, before, begun);
    default: return at(step, "unsure", holder ?? named, before);
  }
}

/** What nobody has is no Task still to be given out while somebody is at it all the same, as a Session of a person's own, or stands still in it. */
const stepOf = ({ step, begun }: Pick<StandsAt, "step" | "begun">, held: boolean): StepName => begun && held ? "做" : step;
/** What the page of one Task takes from its row, so that it says the same as the list: nobody has it; it was sent back, also while it is made again. */
export interface OfRow { unasked: boolean; back: boolean }
export const nobodyTries = "还没人试";
/** `stands`: somebody stands still in it. */
export function rowOf(row: Row, place: Pick<GoalMapTask, "working"> | null, stands: boolean): OfRow {
  const at = standsAt(row);
  return { unasked: (at.waits === "assign" || !!at.begun) && stepOf(at, stands || place?.working === true) === "写清", back: at.back };
}

/** Half an hour to take up what is handed on: the one line for every place that says something waits too long. */
export const longWait = 30 * 60_000;
/** Who stands still may go on by itself in a moment, or be set going: only from here on it is too long. */
export const longStop = 10 * 60_000;

/** Nobody is making it, and nobody sent it back: 协作, the goal map and the page of the Task say it in these words. */
const undone = { broke: "没做成，等重做", check: "检查没过，等重交", redo: "等重做", nobody: "还没派人" };
/** `lead`: the name of the one it was left to, where that is known. */
export const undoneWords = (why: NonNullable<GoalMapTask["again"]>, lead?: string | null): string =>
  why === "merged" ? `PR 已经合了，等${lead ?? "统筹"}收` : why === "stuck" ? `会话做不下去，等${lead ?? "统筹"}定` : undone[why];
/** Left to the lead by a Session of a person's own: it is for nobody else, whoever the Task belongs to. */
export const leftToLead = (task: Pick<GoalMapTask, "again">): boolean => task.again === "merged" || task.again === "stuck";
/** Of what nobody is making, who stands still in it says why, and the lead it was left to goes by their name (`lead`; null: not known). */
export function withStands(map: GoalMap, stops: ReadonlyArray<Pick<Stopped, "taskId" | "cause">>, lead: string | null): GoalMap {
  const stopOf = (task: GoalMapTask) => task.again && stops.find(each => each.taskId === task.id), named = (task: GoalMapTask) => lead !== null && leftToLead(task);
  return map.tasks.some(task => stopOf(task) || named(task)) ? { ...map, tasks: map.tasks.map(task => {
    const stop = stopOf(task);
    return stop || named(task) ? { ...task, ...stop && { stopped: stopWords(stop.cause) }, ...named(task) && { waitingOn: lead } } : task;
  }) } : map;
}

/** One that stands still (`useStops`). `cause`: what stopped it, in a few words. `taskId` null: it was at none; undefined: not read. `reading`: what is known of it is still on its way. */
export interface Stopped { id: string; memberId: string; since: string | null; cause?: string | null; taskId?: string | null; reading?: true }
/** When it is looked at again, and who said so. */
export interface Again { at: string; by: string }
export interface Known {
  /** What the goal map says of each Task. */
  map: ReadonlyMap<string, GoalMapTask>;
  /** The Tasks a decision or a question for the person is listed for, and since when. */
  carded: ReadonlyMap<string, string>;
  /** The Tasks who is to try them is at now, and those who has them is at (`atNow`). */
  tried: ReadonlySet<string>;
  made: ReadonlySet<string>;
  /** Whether that Session is known to rest, or to be at another Task. */
  away: (id: string) => boolean;
  /**
   * Whether the one of the team who goes by that stands still, at whatever Task. `called`: and is called so by the goal map. `identity`: and signs
   * with what the map gives of whom it waits for; then the name is not looked at.
   */
  stands?: (id: string, called?: string, identity?: string | null) => boolean;
  /** What was written of that Task since then: when it is looked at again. Absent: nobody asks for it yet. */
  again?: (taskId: string, since: string | null) => Again | "reading" | null;
  today: string;
  dayOf: (at: string) => string;
}
export interface Item extends Omit<StandsAt, "step" | "waits"> {
  /** A Session of a person's own has it (`sessionHasIt`): nobody of the team does, whoever's it is by role. */
  ownSession?: true;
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
  /** Somebody is at it. `byTurns`: that is told by the Turns of the day alone, and by no Run and not by the goal map. */
  going: boolean;
  byTurns?: true;
  /** What it waits for will never come by itself. */
  over: boolean;
  stop?: Stopped;
  /** Who has it to make stands still, and not in it: why is said where they do (`stop`). */
  halted?: true;
  /** It would wait too long, and is to be looked at again at a time that has not come. */
  again?: Again;
}
export interface StepCount {
  name: (typeof stopsAt)[number];
  count: number;
  /** Since when the one longest there is there. Without those nobody was asked for. */
  since: string | null;
  /** Of `count`: still to be given to somebody, begun or not. */
  unasked: number;
  /** The longest of what waits too long is here. */
  worst: boolean;
}
export interface Flow {
  steps: StepCount[]; long: Item[]; fine: Item[];
  /** To be used on a day that has not come, with nobody standing still in it: only counted, and listed where its step is asked for. */
  rest: Item[];
  /** Sent back by who tried it. */ back: number;
  /** Handed over, and not used for real yet. */ toUse: number;
}

/**
 * Given to nobody and said to be at work while it is being written or made: a Session of a person's own took it without being given it, sent back
 * and made again included. `working`: what the goal map says of it, which a try under way says as well.
 */
export const sessionHasIt = (at: Pick<StandsAt, "unheld" | "step" | "waits">, working: boolean | undefined): boolean =>
  !!at.unheld && working === true && (at.step === "写清" || at.step === "做") && !["lead", "work", "unsure"].includes(at.waits);
/** To be made by who has it, who took it or was asked to. What broke off, or came to nothing, says so in its own words. */
const inHand = ({ step, waits, back }: Pick<StandsAt, "step" | "waits" | "back">): boolean => step === "做" && (["take", "turn", "work", "unsure", "hand", "held"].includes(waits) || waits === "again" && back);

const byAge = (a: { since: string | null }, b: { since: string | null }): number => (a.since ?? "9999").localeCompare(b.since ?? "9999");
/** To be taken up by somebody: with nobody at it, it waits. The rest was taken up, or nobody can take it up yet. */
const takenUp: ReadonlySet<Item["waits"]> = new Set(["assign", "take", "hand", "again", "lead", "try", "release", "close", "check", "answer"]);
/** The half hour counts for it. */
export const toTakeUp = (item: Item): boolean => !item.going && (item.yours || !item.stop && takenUp.has(item.waits));

/** Begun by nobody and given to nobody: it is no handing on yet, and never waits too long. */
export const unasked = (item: Item): boolean => item.waits === "assign" && item.step === "写清" && !item.begun && !item.yours && !item.going;
/** How many Tasks these lines are of. Who stands still at none, or as the second one at the same, has a line of its own and is no Task more. */
export const tasksIn = (items: readonly Item[]): number => items.filter(item => item.key === item.taskId).length;

/** All open work, step by step, and what of it is handed on: what waited too long, then the rest, the longest first. */
export function flowOf(tasks: ReadonlyArray<{ id: string; title: string; at: StandsAt }>, stops: readonly Stopped[], known: Known, now: number): Flow {
  // The one longest at a stand is on the line of its Task; another at the same Task has a line of its own.
  const stopped = new Map<string, Stopped>(), besides: Stopped[] = [];
  for (const stop of [...stops].sort(byAge)) if (!stop.taskId || stopped.has(stop.taskId)) besides.push(stop); else stopped.set(stop.taskId, stop);
  const items = tasks.map(({ id, title, at: row }): Item => {
    const place = known.map.get(id), stop = stopped.get(id), at = { ...row, step: stepOf(row, !!stop || place?.working === true) };
    // `working` is of who makes it, and was read when the Task last changed: a Turn begins and ends without that. Whether somebody is bringing it out
    // or closing it is told by nothing. The map has a Run whose end is not known down as at work, too.
    // Left to the lead, nobody makes it: the map was read before that, and that the lead speaks about it is no making.
    const made = (at.step === "写清" || at.step === "做") && at.waits !== "lead", told = at.waits === "work" || made && place?.working === true && at.waits !== "unsure" && !(at.by && known.away(at.by));
    const byTurns = !told && (made && known.made.has(id) || at.waits === "try" && known.tried.has(id)), going = told || byTurns;
    // Given to nobody, and at work: a Session of a person's own took it. Not where the day's Turns have somebody of the team at it.
    const bySession = told && sessionHasIt(at, place?.working) && !known.made.has(id);
    const item: Item = { ...at, by: bySession || going && at.waits === "assign" ? null : at.by, key: id, taskId: id, title, yours: false, going, ...byTurns && { byTurns }, ...bySession && { ownSession: true as const }, over: !!at.task?.over || at.why === "ended" };
    const asked = known.carded.has(id), theirs = asked || !!place && forThePerson(place);
    // Sent back, and asked of the person: nobody else can move it on, and it is theirs as the rest is. That who has it stands still is said beside their name.
    if (stop && !(item.back && theirs)) return { ...item, stop, since: stop.since, going: false };
    if (theirs) {
      // The map counts from when it was handed over: what is to be used is the person's from the day agreed, what is to be tried from when it could be.
      // It may not have it down as theirs at all: what was sent back is to be made again there, whatever was asked since. Then the card says when that was.
      const since = (place && forThePerson(place) ? place.since : null) ?? known.carded.get(id) ?? null;
      return { ...item, ...stop && { stop }, yours: true, ...asked && { asked: true }, going: false, over: item.over && at.why !== "ended", since: at.waits === "use" ? at.dueAt ?? null : at.step === "试" ? later(since, at.since) : since };
    }
    // Something was asked of somebody else on the way: the phase does not say so, the map does. Asked of the very one that has it and stands still, there
    // is nobody else to wait for; since when it waits is told as before.
    // What a Session of one's own has does not stand still with whoever's it is by its role.
    const halts = (called?: string, identity?: string | null): boolean => !bySession && inHand(at) && !!at.by && !known.made.has(id) && known.stands?.(at.by, called, identity) === true;
    if (place?.place === "waiting_other" && !place.waitingTaskId && place.waitingOn && !at.person && at.why !== "unsound" && ["work", "turn", "hand", "again", "lead"].includes(at.waits)) {
      const own = halts(place.waitingOn, place.waitingActorId);
      return { ...item, waits: "answer", by: own ? at.by : null, from: bySession ? null : at.by, going: false, since: place.since, ...own && { halted: true } };
    }
    // Nobody makes what is with one who stands still, whatever the map had them at; it is waited for since when it was.
    if (halts()) return { ...item, halted: true, going: false };
    // Its day has to be over first; from then on it is counted from when it was to be used.
    return at.waits === "use" ? { ...item, since: at.dueAt ?? null } : item;
  });
  const lineOf = new Map(items.map(item => [item.taskId, item]));
  const elsewhere = besides.concat([...stopped.values()].filter(stop => !lineOf.has(stop.taskId!))).map((stop): Item => {
    const same = stop.taskId ? lineOf.get(stop.taskId) : undefined;
    return { key: stop.id, taskId: stop.taskId ?? null, title: same?.title ?? null, step: same?.step ?? null, waits: "held", since: stop.since, by: null, from: null, back: false, yours: false, going: false, over: false, stop };
  });
  const past = (item: Item): boolean => !!item.since && now - Date.parse(item.since) > longWait;
  const overdue = (item: Item): boolean => item.stop && !item.yours ? !item.stop.reading && (!item.since || now - Date.parse(item.since) >= longStop)
    : item.over || (item.waits === "use" && !item.yours ? !!item.since && known.dayOf(item.since) < known.today : past(item) && toTakeUp(item) && !unasked(item));
  // Somebody sees to it, and said until when it is left alone. Before it is read what was written, it is not put where it may be taken away from again.
  const late = new Set<Item>(), put = (item: Item): Item => {
    if (!overdue(item)) return item;
    const again = item.taskId && !item.yours ? known.again?.(item.taskId, item.since) : null;
    if (again === "reading") return item;
    if (again && Date.parse(again.at) > now) return { ...item, again };
    late.add(item);
    return item;
  };
  const lined = items.map(put), alone = elsewhere.map(put), isLate = (item: Item): boolean => late.has(item);

  const long = [...lined, ...alone.filter(item => item.step)].filter(isLate).sort((a, b) => Number(!!b.over && !b.since) - Number(!!a.over && !a.since) || byAge(a, b));
  const worst = long.find(item => !item.yours && item.since && item.step !== "真用过")?.step;
  const others = [...lined, ...alone.filter(item => item.step)].filter(item => !isLate(item)).sort((a, b) => Number(unasked(a)) - Number(unasked(b)) || byAge(a, b)), listed = (item: Item): boolean => item.waits !== "use" || item.yours || !!item.stop;
  const nowhere = alone.filter(item => !item.step).sort(byAge);
  return {
    steps: stopsAt.map(name => {
      const here = items.filter(item => item.step === name), asked = here.filter(item => !unasked(item));
      return { name, count: here.length, since: asked.filter(item => item.since).sort(byAge)[0]?.since ?? null, unasked: name === "写清" ? here.filter(item => item.waits === "assign" && !item.yours && !item.going && !item.stop).length : 0, worst: name === worst };
    }),
    long: [...nowhere.filter(isLate), ...long],
    fine: [...nowhere.filter(item => !isLate(item)), ...others.filter(listed)], rest: others.filter(item => !listed(item)),
    back: items.filter(item => item.back).length,
    toUse: items.filter(item => item.waits === "use").length,
  };
}

/** Whether it is theirs by that name: their role's, or one of their Sessions'. */
export const isSeatOf = (member: Pick<TeamMember, "roleId" | "sessionIds">, id: string | null | undefined): boolean => !!id && (member.roleId === id || member.sessionIds.includes(id));

/**
 * Who is at what, by the Turns that have no end, whenever they began: the Tasks who has them is at, and those that are being tried. `fresh`: the Turns
 * were read just now. Else the goal map may be the newer of the two, and that somebody is at another Task takes nothing back of what it says.
 */
export function atNow(tasks: ReadonlyArray<{ id: string; at: StandsAt }>, turns: readonly DayTurn[], members: ReadonlyArray<Pick<TeamMember, "id" | "roleId" | "sessionId" | "sessionIds" | "state" | "lead">>, fresh = true): Pick<Known, "tried" | "made" | "away"> {
  const memberOf = (id: string | null) => members.find(member => id !== null && member.sessionIds.includes(id)), at = new Map(tasks.map(task => [task.id, task.at]));
  const tried = new Set<string>(), made = new Set<string>(), busy = new Set<string>();
  for (const { taskId, sessionId, to, waits } of turns) {
    const task = taskId ? at.get(taskId) : undefined, who = memberOf(sessionId);
    // The state is the one of the Session it is talked to in; another of its Sessions is at work while its Turn has no end.
    if (!taskId || to !== null || waits || who && who.sessionId === sessionId && who.state !== "working") continue;
    if (fresh) busy.add(sessionId);
    if (!task) continue;
    const of = (id: string | null) => id === sessionId || !!who && isSeatOf(who, id);
    if (task.waits !== "try") { if (of(task.by)) made.add(taskId); }
    // Who made it is not trying it, and the others speak about it as well, the lead first of all. Where who is to try it is told as one of the team,
    // only theirs is trying it. Mostly it is an identity, which the team does not list, or nobody was written down and it is the role that made it:
    // then any but those two may be the one, and one outside the team only where it is known that one of the team made it.
    else if (of(task.from)) continue;
    else if (task.by !== (memberOf(task.from)?.roleId ?? task.from) && members.some(member => isSeatOf(member, task.by)) ? of(task.by) : who ? !who.lead : !!memberOf(task.from)) tried.add(taskId);
  }
  // A Session is at one Task at a time: at this one, it is in `made`.
  return { tried, made, away: id => { const who = memberOf(id); return busy.has(id) || !!who && who.sessionId === id && who.state === "idle"; } };
}
