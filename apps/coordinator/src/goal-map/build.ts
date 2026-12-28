// Where each Task stands (docs/architecture/goal-map.md). Pure over what was read: the phase and the responsible party are the task list's.
import type { GoalMapTaskFacts, GoalMapFacts } from "@evoloop/adapter-postgres/goal-map";
import { canSignAcceptance, judgeMyDelivery } from "@evoloop/contracts/delivery-for-me";
import { cameToNothing, wasSentBack } from "@evoloop/contracts/came-to-nothing";
import type { GoalMap, GoalMapTask, GoalMeasure, TaskPlace } from "@evoloop/contracts/goal-map";
import { nobodyCanSign } from "../work-management/unsignable.js";
import { pullRequestUrl } from "@evoloop/contracts";
import { dayIn, deriveStageProjection, stageAwaitsReview, type StageProjectionTask } from "@evoloop/contracts/stage-projection";

/** `canAccept` and `human` are what `work acceptance mine` asks of a reader before it lists a delivery for them. */
export interface GoalMapReader { actorId: string; canReview: boolean; canAccept: boolean; human: boolean }

const personPhases = new Set(["awaiting_acceptance", "awaiting_close"]);
const stuckPhases = new Set(["awaiting_prerequisite", "awaiting_release", "blocked", "unknown"]);
const personKinds = new Set(["user", "consumer", "leader", "publisher"]);
/** Why the declared consumer is not asked to use the current delivery yet, or any more. */
const notDueReasons = new Set(["waiting-on-task", "handled", "not-passed", "old-revision"]);

/** The delivery is not up for acceptance: its declared precondition is unmarked, nobody may sign for it as it is written, or `judgeMyDelivery` holds it
 * back from its own consumer. */
function notDue(task: GoalMapTaskFacts["task"], person: (id: string) => boolean): boolean {
  // The mark is asked for whoever accepts; `judgeMyDelivery` only hears of it where a person does.
  if (task.acceptanceConvention?.readiness === "waiting_precondition") return true;
  // Its own consumer, a person where an agent signs: whoever reads it is told it waits for the owner, who can put it right.
  if (nobodyCanSign(task, person)) return true;
  const judged = judgeMyDelivery(task, task.delivery?.consumer ?? "");
  return judged.kind === "none" && notDueReasons.has(judged.reason);
}

export function goalMapTask(facts: GoalMapTaskFacts, reader: GoalMapReader, lookup: {
  name: (id: string) => string; role: (id: string) => string | null; session: (id: string) => string | null; title: (id: string) => string | null;
  /** Whether this member is a person. */
  person: (id: string) => boolean;
}, asOf: string): GoalMapTask {
  const task = facts.task, { phase, responsible } = task;
  // The reader says it of itself, also where the identity file does not hold it (a Hub account).
  const isPerson = (id: string) => lookup.person(id) || reader.human && id === reader.actorId;
  const closed = task.taskState === "done" || phase === "closed";
  const personal = task.personalHandoff !== undefined && (task.personalHandoff.reviewBy !== undefined ||
    ["assigned", "accepted"].includes(task.personalHandoff.state) && ["awaiting_assignment", "ready"].includes(phase));
  const personPhase = personPhases.has(phase) || personal;

  // Whether what the Task waits for is this reader.
  const named = personKinds.has(responsible.kind) && responsible.id === reader.actorId;
  const held = phase === "awaiting_acceptance" && notDue(task, isPerson);
  let mine = named;
  if (phase === "awaiting_acceptance") {
    const judged = judgeMyDelivery(task, reader.actorId, reader.human), spoken = facts.myResult === "used" || facts.myResult === "failed";
    const settled = judged.kind === "used" || judged.kind === "failed" || judged.kind === "check-own" && spoken;
    const mayAnswer = reader.canAccept && (task.acceptanceConvention?.acceptanceTarget !== "human" || reader.human) &&
      canSignAcceptance(task.delivery?.acceptanceMode, task.delivery?.consumer, reader);
    // A signature the service asks for again (`work acceptance mine` lists it too).
    const resign = task.delivery?.resignConsumer === reader.actorId;
    mine = !held && mayAnswer && (resign || !settled && (judged.kind !== "none" || named));
  }
  if (facts.ask?.mine) mine = true;

  const cancelled = phase === "cancelled" || task.taskState === "cancelled";
  // A Run nothing was heard from may still be going: under way here as on the work board. Its turn in a line having come is not a Run yet.
  const atWork = !cancelled && !closed && (phase === "running" || phase === "unknown" || facts.hasTurn || facts.ownSessionHasIt);
  // `rework` to the service is also a Run that broke off and a check that failed, which nobody sent back. And what was sent back is so until it is handed
  // over anew, whatever its phase became since: given out again, reworded, stopped. Only while somebody is making it again it is under way.
  const back = wasSentBack(task) && !atWork && (phase === "rework" || !personPhase && !facts.ask && !stuckPhases.has(phase));
  let place: TaskPlace;
  if (cancelled) place = "cancelled";
  else if (facts.usedForReal) place = "used";
  else if (closed || phase === "awaiting_live_use") place = "handed_over";
  else if (back) place = "rework";
  else if (personPhase || facts.ask) place = mine ? "waiting_you" : "waiting_other";
  else if (stuckPhases.has(phase)) place = "waiting_other";
  else place = task.taskState === "todo" ? "not_started" : "doing";

  const waiting = place === "waiting_you" || place === "waiting_other";
  // The question is what holds it when the phase alone would not be waiting for a person, or when the question is mine.
  const byAsk = waiting && facts.ask !== null && (!personPhase || facts.ask.mine);
  const unmet = phase === "blocked" ? task.dependencies.find(dependency => !dependency.acceptanceSatisfied)?.taskId : undefined;
  const prerequisite = task.waitingTask?.taskId ?? unmet ?? (responsible.kind === "task" ? responsible.id : null);
  const waitingTaskId = place === "waiting_other" && !byAsk ? prerequisite : null;

  // Under way, and nobody is at it.
  const nothing = place === "doing" && !atWork ? cameToNothing(task) : null, toLead = nothing === "merged" || nothing === "stuck";
  // The pages call the lead 统筹 and nothing else (docs/frontend/principles.md).
  let waitingOn: string | null = null, waitingActorId: string | null = null;
  // Whoever follows a Task up may have written a Role there.
  const somebody = (id: string) => { waitingActorId = lookup.role(id) === null ? id : null; return lookup.name(id); };
  const person = (id: string | null, kind: string) => id ? somebody(id) : kind === "leader" ? "统筹" : null;
  if (place === "used" || place === "cancelled") waitingOn = null;
  else if (place === "handed_over") waitingOn = !closed && facts.useBy ? somebody(facts.useBy) : null;
  else if (byAsk) waitingOn = somebody(facts.ask!.from);
  else if (waitingTaskId) waitingOn = lookup.title(waitingTaskId);
  // The list still names the role the Task belongs to.
  else if (toLead) waitingOn = person(null, "leader");
  // Nothing says who will mark the precondition or put the delivery right: the Task's owner, not the consumer the list names.
  else if (held) waitingOn = task.owner ? lookup.role(task.owner) : null;
  else if (responsible.kind === "role") waitingOn = responsible.id ? lookup.role(responsible.id) : null;
  else if (responsible.kind === "session") waitingOn = responsible.id ? lookup.session(responsible.id) : null;
  else if (personKinds.has(responsible.kind)) waitingOn = person(responsible.id, responsible.kind);

  const since = place === "cancelled" ? null
    : place === "used" ? facts.usedAt ?? task.dates.completedAt
    : place === "handed_over" ? facts.handedAt ?? task.dates.completedAt
    : byAsk && !personPhase ? facts.ask!.at
    : toLead ? task.ownSessionLeft!.at
    : task.timing.current.startedAt;

  const open = place !== "cancelled" && !closed;
  const toUse = place === "handed_over" && !closed && facts.useBy === reader.actorId && facts.useDueAt !== null && Date.parse(facts.useDueAt) <= Date.parse(asOf);
  const toAccept = place === "waiting_you" && phase === "awaiting_acceptance" && !byAsk && task.reader?.kind !== "opinion";
  // Nothing here sees what somebody outside does once they have taken it: not said, rather than that nobody is at it.
  const outside = open && task.assignment?.targetKind === "external" && task.assignment.state === "accepted";
  const checkedBy = task.delivery?.observationActorId, checker = checkedBy ? lookup.name(checkedBy) : null;
  return {
    id: task.taskId, title: task.title, goalId: task.goal?.goalId ?? null, stageId: task.stage?.stageId ?? null,
    place, since, waitingOn, waitingActorId, waitingTaskId, owner: task.owner ?? null,
    forYou: place === "waiting_you" || toUse, forYouTo: toUse ? "use" : toAccept ? "accept" : null,
    closed: task.taskState === "done" || task.taskState === "cancelled" || closed,
    useDueAt: place === "handed_over" && !closed ? facts.useDueAt : null,
    sessionId: !open ? null : task.sessionLine?.sessionId ??
      (task.assignment && task.assignment.state !== "released" && task.assignment.targetKind === "owned" ? task.assignment.targetId : null),
    workSessionId: facts.ranBy ?? (task.assignment?.targetKind === "owned" && task.assignment.state !== "released" ? task.assignment.targetId : null),
    ...atWork || !outside ? { working: atWork } : {},
    ...nothing ? { again: nothing } : {},
    checkedBy: checkedBy && facts.checkedAt ? { id: checkedBy, name: checker === checkedBy ? null : checker, at: facts.checkedAt } : null,
    pullRequest: facts.artifactRef ? pullRequestUrl(facts.artifactRef) : null,
    dependsOn: task.dependencies.map(dependency => dependency.taskId),
  };
}

/** Three days without a reading are counted for the page: a number nobody read for so long would pass for today's. */
const unreadAfterDays = 3;
export function goalMeasure(measure: Omit<GoalMeasure, "unreadDays">, today: string, name: (id: string) => string): GoalMeasure {
  const last = measure.readings.at(-1), days = last ? Math.round((Date.parse(today) - Date.parse(last.readOn)) / 86_400_000) : 0;
  return { ...measure, setBy: name(measure.setBy), readings: measure.readings.map(reading => ({ ...reading, by: name(reading.by) })),
    unreadDays: days >= unreadAfterDays ? days : null };
}

export function buildGoalMap(facts: GoalMapFacts, reader: GoalMapReader, asOf: string, timeZone: string, person: (id: string) => boolean): GoalMap {
  const titles = new Map(facts.tasks.map(item => [item.task.taskId, item.task.title]));
  const role = (id: string) => facts.roleTitles.get(id) ?? null;
  const lookup = {
    name: (id: string) => facts.names.get(id) ?? role(id) ?? id,
    role,
    session: (id: string) => role(facts.sessionRoles.get(id) ?? ""),
    title: (id: string) => titles.get(id) ?? null,
    person,
  };

  const stageTasks: StageProjectionTask[] = facts.tasks.map(({ task, usedForReal }) => ({
    taskId: task.taskId, phase: task.phase, state: task.taskState, usedForReal,
    link: task.stage ? { stageId: task.stage.stageId } : null,
  }));
  const project = (stages: typeof facts.stages) =>
    deriveStageProjection({ asOf, timeZone, stages, milestones: facts.milestones, reviews: facts.reviews, tasks: stageTasks });
  const current = new Set(facts.goals.flatMap(goal => project(facts.stages.filter(stage => stage.goalId === goal.id)).currentStageId ?? []));
  const deliverables = new Map(facts.stages.map(stage => [stage.id, stage.deliverable]));

  const today = dayIn(asOf, timeZone);
  return {
    asOf, today, timeZone, measures: true,
    goals: facts.goals.map(goal => {
      const measure = facts.measures.get(goal.id);
      return { id: goal.id, outcome: goal.outcome, measure: measure ? goalMeasure(measure, today, lookup.name) : null };
    }),
    stages: project(facts.stages).stages.map(stage => ({
      id: stage.id, goalId: stage.goalId,
      name: stage.shortName?.trim() || deliverables.get(stage.id)?.split("\n").map(line => line.trim()).find(Boolean) || "未命名阶段",
      dueOn: stage.dueOn, status: stage.status, statusLabel: stage.statusLabel,
      current: current.has(stage.id),
      reviewForYou: reader.canReview && stageAwaitsReview(stage),
    })),
    tasks: facts.tasks.map(item => goalMapTask(item, reader, lookup, asOf)),
    truncated: facts.truncated,
  };
}
