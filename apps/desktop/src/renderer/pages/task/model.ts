/**
 * Which of the four times a Task is at, the five steps at the head of its page, and the places somebody is asked to look at. Worked out
 * from the stored facts only: what is not stored is not said.
 */
import { acceptanceConditions, sendsNothingBack, taskOpinionReason, type ConsumerObservation, type Delivery, type TaskDetail } from "@evoloop/contracts";
import { capabilityName } from "@evoloop/contracts/capability-names";
import { taskAcceptanceReason } from "@evoloop/contracts/task-acceptance-words";
import type { SessionLineEntry } from "@evoloop/contracts/session-line";
import type { GoalMap, GoalMapTask } from "../../../shared/goal-map";
import { leftToLead, nobodyTries, undoneWords, type OfRow } from "../../../shared/steps";
import { shortDay, type Zone } from "../../../shared/day";
import { placeOf } from "../goals/look";
import { hollowDot } from "../../shell/state";

export type Phase = "draft" | "doing" | "review" | "done" | "cancelled";

/** One thing to try. `how` alone where the Task was written as free text. */
export interface Place { number: number; how: string; expect: string | null; mine: "passed" | "failed" | null; /** What I said was wrong. */ said: string | null }

export interface Step {
  name: "写清" | "做" | "试" | "上线" | "真用过";
  state: "done" | "now" | "ahead";
  /** Whose turn colours it: the person's, an agent's, or nobody's. `still`: begun, and nobody is making it. */
  tone: "yours" | "working" | "idle" | "still";
  note: string;
  /** For a note that ends in a time: since when. */
  since: string | null;
}

export type Facts = Pick<TaskDetail, "task" | "revision" | "proposal" | "deliveries" | "observations" | "closures" | "completion"> & { basis?: TaskDetail["basis"] };

export const newest = <T extends { createdAt: string }>(items: readonly T[] | undefined): T | undefined =>
  items?.reduce<T | undefined>((best, item) => !best || item.createdAt >= best.createdAt ? item : best, undefined);

/** The delivery of the Task as it is written now; an older one says nothing about it. */
export function currentDelivery(detail: Pick<Facts, "revision" | "deliveries">): Delivery | null {
  const last = newest(detail.deliveries);
  return last && last.taskRevisionId === detail.revision.id ? last : null;
}

/**
 * The delivery whose work there is to show. Closing a Task writes its wording anew, so of a closed one `currentDelivery` has nothing: there it is
 * the delivery the last close was made on.
 */
export function deliveryOf(detail: Pick<Facts, "task" | "revision" | "deliveries" | "closures">): Delivery | null {
  const closedOn = detail.task.state === "done" ? newest(detail.closures)?.deliveryId : undefined;
  return detail.deliveries?.find(item => item.id === closedOn) ?? currentDelivery(detail);
}

const onDelivery = (detail: Pick<Facts, "observations">, delivery: Delivery | null): ConsumerObservation[] =>
  delivery ? (detail.observations ?? []).filter(item => item.deliveryId === delivery.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : [];

/** It asks the author to change something, as the service counts it (`sendsBack` in core). */
export const returns = (item: ConsumerObservation, flowName: string | null | undefined): boolean =>
  item.result === "failed" || item.result === "notUsed" && item.reviewVerdict !== "owner" && !sendsNothingBack(item, flowName);
/** Sent back: of those that say something of this delivery, the last one asks for a change. A later pass ends it. */
const sentBack = (seen: readonly ConsumerObservation[], flowName: string | null | undefined): boolean => {
  const last = seen.filter(item => item.result === "used" || returns(item, flowName)).at(-1);
  return !!last && last.result !== "used";
};

/** Somebody has answered of the delivery as the Task stands that it goes back: in trying it, or in using it. */
export function sentBackNow(detail: Pick<Facts, "revision" | "deliveries" | "observations" | "proposal" | "completion">): boolean {
  const delivery = currentDelivery(detail);
  const use = newest(detail.completion?.liveUse?.records.filter(record => record.deliveryId === delivery?.id));
  return use?.result === "bad" || sentBack(onDelivery(detail, delivery), detail.proposal?.flowName);
}

/** The one asked to accept it is the person here. */
export const asksMe = (detail: Facts, me: string): boolean =>
  detail.proposal?.consumer === me && detail.proposal.acceptanceMode !== "independent_agent";

const accepted = (seen: readonly ConsumerObservation[], consumer: string | undefined): boolean =>
  seen.filter(item => !consumer || item.observer === consumer).at(-1)?.result === "used";

/**
 * The delivery of the Task as it is written now stands accepted and nothing since has sent it back: what its page, card and line go by. While the map has
 * it being made, it was sent back all the same: by another step of its Flow, say, and who is asked last found it good.
 */
export function acceptedNow(detail: Pick<Facts, "revision" | "deliveries" | "observations" | "proposal">, standing: Pick<GoalMapTask, "place"> | null): boolean {
  const delivery = currentDelivery(detail), seen = onDelivery(detail, delivery);
  return !!delivery && standing?.place !== "rework" && standing?.place !== "doing" && !sentBack(seen, detail.proposal?.flowName) && accepted(seen, detail.proposal?.consumer);
}

/**
 * What the goal map says of this Task, so that 目标与任务 and its page say the same. Null: it is not there, or was worked out before something
 * here happened; then the page goes by the facts alone until the map is read again.
 */
export function standingOf(map: GoalMap | null | undefined, detail: Facts): GoalMapTask | null {
  const entry = map?.tasks.find(item => item.id === detail.task.id);
  if (!map || !entry) return null;
  // Starting, rewording and dropping a Task each write a new revision; handing over and real use write their own.
  const completion = detail.completion, changes = [detail.revision.createdAt, completion?.handedOver?.handedOverAt,
    ...[...detail.deliveries ?? [], ...detail.observations ?? [], ...detail.closures ?? [], ...completion?.liveUse?.records ?? []].map(item => item.createdAt)];
  return Date.parse(map.asOf) >= Math.max(0, ...changes.flatMap(at => at ? [Date.parse(at)] : [])) ? entry : null;
}

/** The service's place decides which of the times it is; the facts decide only what the place does not: whether the person is asked to look. */
export function phaseOf(detail: Facts, me: string, standing: GoalMapTask | null = null): Phase {
  const local = factPhase(detail, me);
  switch (standing?.place) {
    case "cancelled": return "cancelled";
    case "used": case "handed_over": return "done";
    case "rework": case "doing": return "doing";
    case "not_started": return "draft";
    // Waiting for somebody else: not for this person's verdict, except where it waits for what must happen before it can be tried.
    case "waiting_other": return local === "review" && !(detail.proposal?.acceptancePrecondition && detail.proposal.acceptancePrecondition !== "none") ? "doing" : local;
    default: return local;
  }
}

function factPhase(detail: Facts, me: string): Phase {
  const { task, completion } = detail;
  if (task.state === "cancelled") return "cancelled";
  if (task.state === "done" || completion?.handedOver) return "done";
  const delivery = currentDelivery(detail);
  if (delivery?.technicalResult === "passed") {
    const seen = onDelivery(detail, delivery);
    if (asksMe(detail, me) && !sentBack(seen, detail.proposal?.flowName) && !accepted(seen, me)) return "review";
  }
  return task.state === "todo" && !detail.deliveries?.length ? "draft" : "doing";
}

/** What there is to try, one entry for each written condition: whatever counts them, counts these. */
export function itemsOf(detail: Pick<Facts, "revision" | "proposal">): Array<{ how: string; expect: string | null }> {
  const conditions = acceptanceConditions(detail.revision.acceptance), written = detail.proposal?.acceptanceItems;
  return written && (!conditions.length || written.length === conditions.length)
    ? written.map(item => ({ how: item.how ?? "", expect: item.expect ?? null }))
    : conditions.map(condition => ({ how: condition, expect: null }));
}

/** What there is to try, with what I have already said of each on the delivery that waits. */
export function placesOf(detail: Facts, me: string): Place[] {
  const items = itemsOf(detail);
  const mine = onDelivery(detail, currentDelivery(detail)).filter(item => item.observer === me);
  return items.map((item, index) => {
    // The last time it was looked at counts; a record that left it unchecked says nothing of it.
    const last = mine.map(record => record.conditionReview?.results[index]).filter(result => result && result.result !== "notChecked").at(-1);
    return { number: index + 1, ...item, mine: last?.result === "passed" ? "passed" : last?.result === "failed" ? "failed" : null,
      said: last?.result === "failed" ? last.reason : null };
  });
}

/** Which of the written conditions still lack a side: the Task cannot start with these. */
export const unwritten = (detail: Facts): Array<{ number: number; missing: "how" | "expect" }> =>
  (detail.proposal?.acceptanceItems ?? []).flatMap((item, index) => [
    ...item.how ? [] : [{ number: index + 1, missing: "how" as const }],
    ...item.expect ? [] : [{ number: index + 1, missing: "expect" as const }],
  ]);

/** A few reasons of a wording are written by the service, for agents and logs. */
const serviceReasons: ReadonlyArray<readonly [RegExp, string]> = [
  [/^Initial task$/, "写下任务"],
  [/^Runtime dispatch reserved$/, "派出去做一轮"],
  [/^Managed dispatch [0-9a-f-]{36}$/i, "自动派出去做"],
  [/^schedule [0-9a-f-]{36} at \S+$/i, "按日程生成的"],
  [/^Task timing series [0-9a-f-]{36} at \S+$/i, "按每天重复生成的"],
  [/^Task content updated for future occurrences$/, "以后各次也照这样改"],
  [/^Session line: started after the Session's execution confirmation \(entry \S+\)$/, "开工"],
  [/^division-transfer:\S+$/, "换了负责的职责"],
];
/** Such a reason in Chinese, with no identifier. Null: a person wrote it, and it is shown as written. */
export const toldByService = (reason: string): string | null => serviceReasons.find(([written]) => written.test(reason))?.[1] ?? null;

const servicePrefix = /^(?:External reference [\w-]+|Scheduled Task cancelled when taken out of the line): /;
/** The words a person gave, without the English the service puts before them. */
export const personsWords = (reason: string): string => reason.replace(servicePrefix, "");

/** A page with one box fills the other field of the record with its own sentence: the service's for an opinion, the web page's for an acceptance. */
const filled = new Set([taskOpinionReason, taskAcceptanceReason]);
/** What whoever made the record wrote. */
export const wordsOf = (item: Pick<ConsumerObservation, "reason" | "evidence">): string => filled.has(item.reason) ? item.evidence : item.reason;

/**
 * Why a Task that is in a Session's queue has not started, in the service's own terms. Null: it is in none. The queue writes `CODE: sentence`;
 * what is lacking or cannot be tried stands in the sentence before its first full stop.
 */
/** `more`: the whole of it, for who rests the pointer on the words. */
export function queuedWords(entry: Pick<SessionLineEntry, "state" | "suspendReason"> | null | undefined): { words: string; dot: string; more?: string; waits: boolean } | null {
  if (!entry || entry.state === "started" || entry.state === "withdrawn") return null;
  if (entry.state !== "suspended") return { words: "排队中", dot: "bg-running", waits: true };
  if (!/^CAPABILITY_(LACKING|UNTRIED):/.test(entry.suspendReason ?? "")) return { words: "停住了", dot: "bg-destructive", more: "开工停住了，要统筹处理", waits: false };
  const said = entry.suspendReason!.split("。")[0]!, lacking = Object.values(capabilityName).filter(name => said.includes(name));
  return { words: "缺能力", dot: hollowDot, more: `在等：${lacking.join("、") || "能力"}`, waits: true };
}

/**
 * Whether the service takes this person's record of how it served, now: only of a Task under way, on its latest delivery, of the wording it has,
 * while that one still counts as handed over, from the agreed user who did not deliver it, until somebody has recorded that it served well.
 */
export function mayRecordUse(detail: Facts, me: string): boolean {
  const delivery = currentDelivery(detail), live = detail.completion?.liveUse;
  return detail.completion?.boundary === "used" && detail.task.state === "in_progress" && !!detail.completion.handedOver && !!delivery
    && live?.plan?.by === me && !(detail.deliveries ?? []).some(item => (item.submittedByActorId ?? item.actorId) === me)
    && !(live.records ?? []).some(record => record.result === "good" && record.deliveryId === delivery.id);
}

/**
 * What of a Task was written by others: what they delivered, saw, used and closed, the wording they gave it, and a merge. A change that
 * comes with nothing new here is the person's own doing.
 */
export function othersWrote(detail: Facts, me: string): string[] {
  const theirs = <T extends { id: string }>(items: readonly T[] | undefined, by: (item: T) => string) => (items ?? []).filter(item => by(item) !== me).map(item => item.id);
  return [
    detail.task.id,
    ...detail.revision.actorId === me ? [] : [detail.revision.id],
    ...theirs(detail.deliveries, item => item.submittedByActorId ?? item.actorId),
    ...theirs(detail.observations, item => item.actorId),
    ...theirs(detail.completion?.liveUse?.records, item => item.actorId),
    ...theirs(detail.closures, item => item.actorId),
    ...detail.completion?.fact?.state === "merged" ? ["merged"] : [],
  ];
}

/** What others saw of this delivery: not me. */
export const othersSaw = (detail: Facts, me: string): ConsumerObservation[] =>
  onDelivery(detail, currentDelivery(detail)).filter(item => item.observer !== me);

/** `name`: how to call an identity or a role. `waiting`: what has to happen before it can be tried, or null. */
/**
 * What a press on 好用 or 不好用 records, or what is still to be written. A person who says it served need say no more: the record says they
 * pressed, and nothing is made up about what they saw. What did not serve has to be said, for whoever is to change it; and an agent says what
 * it saw, as the service asks of it.
 */
const pressedGood = "没写字，按了‘好用’";
/** `inBox`: what is missing is words, and it is said by the empty box itself. */
export function recordOf(result: "good" | "bad", typed: string, human: boolean, unserved = false): { words: string } | { missing: string; inBox?: true } {
  const words = typed.trim();
  // Written under 哪里不对, the words are a complaint: they are never recorded as what served.
  if (words && unserved && result === "good") return { missing: "框里写的是哪里不对，清掉再按“好用”" };
  if (words) return { words };
  if (result === "bad") return { missing: "写一句哪里不对，再按", inBox: true };
  return human ? { words: pressedGood } : { missing: "写一句你看到了什么，再按", inBox: true };
}
/** Of words on their way or come back: those the person wrote. What stood in for them never goes into their box. */
export const ownWords = (words: string): string => words === pressedGood ? "" : words;

/** Real use the person agreed to: until the service says its day has come they are told the day and the place, not that it waits for them. */
export function tryWords(plan: { dueAt?: string; where?: string }, standing: Pick<GoalMapTask, "forYou"> | null, zone: Zone): string {
  if (!plan.where) return "等你用";
  return standing?.forYou || !plan.dueAt || !zone ? `到${plan.where}用一次` : `约了 ${shortDay(plan.dueAt, zone)} 去${plan.where}用一次`;
}

export function stepsOf(detail: Facts, me: string, name: (id: string) => string, waiting: string | null = null, standing: GoalMapTask | null = null,
  revisions: ReadonlyArray<{ state: string; createdAt: string }> | null, zone: Zone, /** What its row in the list says; null: not read. */ row: OfRow | null = null,
  /** How long what was handed in has been merged, once that is a day and known: "合了 3 天". */ merged: string | null = null,
  /** Who 协作 says it waits for to be tried (`triedOf`); null: nobody. Absent: it does not wait for a try, or that is not read. */ awaited?: string | null): Step[] {
  const { task, proposal, completion } = detail, phase = phaseOf(detail, me, standing);
  const delivery = currentDelivery(detail);
  const steps: Step[] = [];
  const add = (step: Step["name"], state: Step["state"], note = "", tone: Step["tone"] = "idle", since: string | null = null) =>
    steps.push({ name: step, state, note, tone, since });
  const missing = unwritten(detail).length, owner = task.owner ? name(task.owner) : "";

  // Made again now, the map has it under way: that it was sent back its row says.
  const back = sentBackNow(detail) || standing?.place === "rework" || !!standing && !!row?.back, made = !!delivery && delivery.technicalResult === "passed" && !back;
  const unasked = phase === "doing" && !made && !back && !!row?.unasked;
  if (phase === "draft") add("写清", "now", missing ? `还差 ${missing} 样` : "写清了", standing?.place === "waiting_you" ? "yours" : "idle");
  // Begun, and nobody has it any more: it is to be given to somebody first, as the list has it.
  else if (unasked) add("写清", "now", undoneWords("nobody"), "still");
  // The wording is written anew by many things, so the current one's time is not when this step ended: the first one under way is. Not
  // read, or never under way: no time rather than a wrong one.
  else add("写清", "done", "", "idle", revisions?.find(item => item.state === "in_progress")?.createdAt ?? null);

  const pull = completion?.pullRequest ?? null;
  if (made || phase === "done") add("做", "done", pull ? `PR ${pull}` : "", "idle", pull ? null : delivery?.createdAt ?? null);
  // What nobody is making is said as everywhere, after who has it; made again now, it was sent back all the same.
  else if (phase === "doing" && !unasked) add("做", "now", back ? `${owner}返工` : standing?.again ? [(standing.again === "nobody" || leftToLead(standing)) && !standing.stopped ? "" : owner, placeOf(standing)].filter(Boolean).join("，") : delivery ? `${owner}，检查没过` : owner,
    standing?.again || standing?.place === "rework" ? "still" : "working");
  else add("做", "ahead", owner);

  const tried = acceptedNow(detail, standing);
  const trier = proposal?.consumer ? name(proposal.consumer) : "";
  if (tried || phase === "done") add("试", "done", trier);
  else if (phase === "review") add("试", "now", waiting ? `等${waiting}` : "等你看", waiting ? "idle" : "yours", delivery!.createdAt);
  else if (made) add("试", "now", trier ? `等${trier}看` : "等验收", "idle", delivery!.createdAt);
  else add("试", "ahead", trier);

  // Only for work that goes through a pull request.
  if (pull) {
    const merged = completion?.fact?.state === "merged" || task.state === "done";
    add("上线", merged ? "done" : tried ? "now" : "ahead", merged ? "" : tried ? "等合并" : "");
  }

  // Whether it was used for real is the goal map's to say, of a Task that names no real use as of one that does.
  // Waiting for somebody to use it: the time said of the step is how long it has been merged.
  let unused: string | null = null;
  if ((completion?.boundary ?? proposal?.completionBoundary) !== "used") {
    if (standing?.place === "handed_over") add("真用过", "ahead", "还没真用");
    else if (standing?.place === "used") add("真用过", "done");
  } else {
    const records = (completion?.liveUse?.records ?? []).filter(record => !delivery || record.deliveryId === delivery.id);
    const good = records.filter(record => record.result === "good").at(-1), bad = records.some(record => record.result === "bad");
    const plan = completion?.liveUse?.plan ?? null;
    if (standing?.place === "used") add("真用过", "done", "", "idle", good?.usedAt ?? null);
    // Handed over or recorded on the Task, and the map not read: neither that it was used nor whom it waits for is guessed.
    else if (!standing && (completion?.handedOver || good)) add("真用过", "ahead", "还没读到");
    else if (completion?.handedOver) {
      // It waits for the person only once its day has come: until then it is shown as anybody else's turn is, with no time it has waited.
      const early = plan?.by === me && !!plan.dueAt && !standing?.forYou;
      add("真用过", "now", plan ? plan.by === me ? tryWords(plan, standing, zone) : `等${name(plan.by)}用` : "还没约谁用", plan?.by === me && !early ? "yours" : "idle", early ? null : completion.handedOver.handedOverAt);
      if (!early && !records.length) unused = merged;
    }
    else add("真用过", "ahead", bad ? "上次不好用" : plan ? plan.by === me ? "你" : name(plan.by) : "");
  }
  // Waiting for somebody, as the list says it: the step it is at says for whom.
  const at = steps.find(step => step.state === "now");
  // At a try it is whom 协作 says it waits for: whom the lead wrote of it, in a note, does not stand in for who was asked.
  if (at?.name === "试" && awaited !== undefined && phase !== "review" && !waiting && standing?.place !== "waiting_you") Object.assign(at, { note: awaited ? `等${awaited}` : nobodyTries, tone: "idle" });
  else if (at && standing?.place === "waiting_other" && standing.waitingOn && !waiting) Object.assign(at, { note: `等${standing.waitingOn}`, tone: "idle" });
  if (at && standing?.place === "waiting_you" && at.tone !== "yours" && !waiting) Object.assign(at, { note: "等你", tone: "yours" });
  const use = steps.find(step => step.name === "真用过" && step.state === "now");
  if (use && unused) Object.assign(use, { note: `${use.note}，${unused}`, since: null });
  return steps;
}

/**
 * The Session whose conversation the page shows: the one the Task is assigned to. Ending a Task releases an assignment nobody
 * confirmed, and the conversation it had is still the one to show, so for an ended Task the state does not matter.
 */
export function conversationSessionOf(assignment: { state: string; target: { kind: string; sessionId?: string } } | null | undefined,
  taskState: string): string | null {
  if (!assignment || assignment.target.kind !== "owned" || !assignment.target.sessionId) return null;
  const ended = taskState === "done" || taskState === "cancelled";
  return ended || assignment.state !== "released" ? assignment.target.sessionId : null;
}
