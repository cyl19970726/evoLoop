// The Task page in figures (docs/frontend/pages/tasks.md 中间、右栏; design drawing WorkE): where the Task stands on the
// step bar, how many completion conditions it lists and what is recorded about them, what happened in order, which open
// Tasks wait on it, and its milestone as a span of days. Pure, so the page and its tests agree. Every figure comes from a
// record the page read; what was not read is said as not read, never drawn as 0 or as a made-up state.
import type { LiveUseRecord, TaskRevision, TaskState } from "@evoloop/contracts";
import type { TaskSessionAssignment } from "@evoloop/contracts/session-assignments";
import type { ConsumerObservation, Delivery, TaskClosure } from "@evoloop/contracts/workflow";
import type { LeaderWorkPhase, LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { IconName, StatusTone, Tone } from "@evoloop/ui";
import { calendarDaysBetween } from "../../shared/duties";
import { taskStepOf, taskSteps } from "../../shared/taskSteps";
import { taskStateLabel } from "./taskCommands";
import type { ReadState } from "./taskFactsPresentation";

/** A status tone as a chip: the colour and the icon, so the state never rests on colour alone. Done is neutral (ink), as in every list. */
export const statusChip: Record<StatusTone, { tone: Tone; icon: IconName }> = {
  progress: { tone: "running", icon: "progress" }, waiting: { tone: "waiting", icon: "clock" }, blocked: { tone: "blocked", icon: "warning" },
  done: { tone: "ink", icon: "check" }, idle: { tone: "idle", icon: "circle" }, unknown: { tone: "idle", icon: "help" }, history: { tone: "idle", icon: "history" },
};

const useWord: Record<ConsumerObservation["result"], string> = { used: "已使用", failed: "使用失败", notUsed: "未使用" };

const byTime = <T extends { createdAt: string }>(items: readonly T[]) => [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

/** The latest delivery and the latest use recorded for it; an older delivery's use is never borrowed. */
export function latestDeliveryUse(deliveries: readonly Delivery[], observations: readonly ConsumerObservation[]) {
  const delivery = byTime(deliveries).at(-1) ?? null;
  const use = delivery ? byTime(observations.filter(item => item.deliveryId === delivery.id)).at(-1) ?? null : null;
  return { delivery, use, count: deliveries.length };
}

/**
 * What a delivery nobody has answered yet is: still waiting for its acceptance, or one whose technical check failed, which never entered acceptance
 * (the author owes a new delivery). A delivery with an answer of its own is neither.
 */
export function unansweredDeliveryKind(delivery: Pick<Delivery, "technicalResult">, answer: unknown): "waiting" | "check-failed" | null {
  if (answer) return null;
  return delivery.technicalResult === "failed" ? "check-failed" : "waiting";
}

/** The most recent recorded review, including while a newer delivery waits for its own review. */
export function latestTaskReview(observations: readonly ConsumerObservation[]) {
  return byTime(observations).at(-1) ?? null;
}

export interface StepBar {
  /** The step in progress for `Steps` (4: all done); NaN when the phase is not read, which the bar draws unlit and says so. */
  current: number;
  /** The second line under each step, from a record; undefined where nothing is recorded. */
  notes: (string | undefined)[];
  /** Why the bar has no place, in words; null when it is placed. */
  caption: string | null;
  /** A cancelled Task has no place on the four steps: no bar, only the caption. */
  hidden: boolean;
}

export type AssignmentStanding = "loading" | "failed" | "none" | "assigned" | "accepted" | "released";

/**
 * The step bar under a Task's title, placed from its reconciliation phase (shared/taskSteps.ts, the same mapping as the agent's page). A closed Task is
 * past all four; a projection that is still being read, failed or is not registered leaves the bar unplaced and says which.
 */
export function taskStepBar(input: {
  state: TaskState; read: ReadState; phase: LeaderWorkPhase | null; assignment: AssignmentStanding; deliveries: number; latestUse: ConsumerObservation["result"] | null;
}): StepBar {
  const { state, read, phase } = input;
  const step = state === "done" ? taskStepOf("closed") : state === "cancelled" ? taskStepOf("cancelled") : read === "ready" ? taskStepOf(phase) : { kind: "unread" as const };
  const caption = state === "cancelled" ? "任务已取消，不在四步上。"
    : step.kind !== "unread" ? null
      : read === "loading" || read === "checking" ? "正在核对进度…"
        : read === "failed" ? "进度未读到：当前工作安排暂不可读取。"
          : !phase ? "当前工作安排未登记，进度放不到四步上。" : "结果未知，进度待核对。";
  const current = step.kind === "at" ? step.current : Number.NaN;
  const assigned = ({ loading: undefined, failed: "未读到", none: "未分派", assigned: "已分派", accepted: "已接受", released: "已释放" } as const)[input.assignment];
  // A closed Task waits for nothing: its two last steps say only what is on record (a Task may be closed by a decision, with no delivery at all).
  const closed = state === "done";
  const notes: (string | undefined)[] = [
    assigned,
    current === 1 ? "现在" : undefined,
    input.deliveries ? `第 ${input.deliveries} 份` : closed ? "没有交付记录" : "还没有",
    input.latestUse ? useWord[input.latestUse] : closed ? "已关闭" : input.deliveries ? "待验收" : "等交付",
  ];
  // The step in progress says 现在 unless its own record says more (承接: who took it is the news).
  if (current >= 0 && current < taskSteps.length && current !== 0) notes[current] = "现在";
  return { current, notes, caption, hidden: state === "cancelled" };
}

/**
 * How many completion conditions the text lists, when it is one list (numbered or bulleted) and nothing else; null when it is prose, a table or anything
 * the reader would have to count by judgement. Continuation lines (indented) and blank lines belong to the item above.
 */
export function conditionCount(markdown: string): number | null {
  let count = 0;
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (/^(?:\d{1,9}[.)]|[-*+])\s+\S/.test(line)) { count += 1; continue; }
    if (count > 0 && /^\s{2,}\S/.test(line) && !/^\s*```/.test(line)) continue;
    return null;
  }
  return count || null;
}

export interface Standing { key: string; tone: Tone; icon: IconName; text: string; overdue?: boolean }

/**
 * What the records say about meeting the completion conditions as a whole: the closure (it records the acceptance as met), the latest delivery and its use,
 * and the declared completion boundary. No record says which single condition is met, so none is ticked.
 */
export function completionStandings(input: {
  deliveries: readonly Delivery[]; observations: readonly ConsumerObservation[]; closures: readonly TaskClosure[];
  boundary: { value: string; tone: "ok" | "wait" | "unknown" | "plain" } | null;
  who(actorId: string): string; when(at: string): string;
}): Standing[] {
  const out: Standing[] = [];
  const closure = byTime(input.closures).at(-1);
  if (closure) out.push({ key: "closure", tone: "ink", icon: "check", text: `关闭时记录验收已满足 · ${input.who(closure.actorId)} · ${input.when(closure.createdAt)}` });
  const { delivery, use, count } = latestDeliveryUse(input.deliveries, input.observations);
  if (!delivery) out.push({ key: "use", tone: "idle", icon: "box", text: "还没有交付，也就没有验收记录" });
  // A closed Task waits for nothing: a delivery without a use record is said as that, not as 待验收.
  else if (!use) out.push(closure ? { key: "use", tone: "idle", icon: "box", text: `第 ${count} 份交付没有使用记录` }
    : { key: "use", tone: "waiting", icon: "clock", text: `第 ${count} 份交付待验收` });
  else out.push({ key: "use", tone: use.result === "used" ? "ink" : use.result === "failed" ? "blocked" : "waiting", icon: use.result === "used" ? "check" : "warning",
    text: `最新验收：${useWord[use.result]} · ${input.who(use.observer)} · ${input.when(use.createdAt)}` });
  if (input.boundary) {
    const tone = ({ ok: "ink", wait: "waiting", unknown: "idle", plain: "idle" } as const)[input.boundary.tone];
    out.push({ key: "boundary", tone, icon: input.boundary.tone === "ok" ? "merge" : input.boundary.tone === "wait" ? "clock" : "merge", text: `完成边界：${input.boundary.value}` });
  }
  return out;
}

export type ProgressActor = { kind: "actor"; actorId: string | null } | { kind: "agent"; key: string };
export interface ProgressEvent {
  key: string;
  at: string;
  who: ProgressActor;
  /** What happened, after the name. */
  text: string;
  /** The agent to name when the sentence mentions one (分派给 …). */
  object?: { key: string };
}

/**
 * What happened to the Task, oldest first, from the records the page reads: its creation and each change of state (the revisions), each assignment
 * version (the assignment history), each delivery, each use recorded for one, and the closure. Edits that did not change the state stay in 历史.
 */
export function progressEvents(input: {
  revisions: readonly Pick<TaskRevision, "id" | "version" | "state" | "actorId" | "createdAt">[] | null;
  assignments: readonly TaskSessionAssignment[] | null;
  deliveries: readonly Delivery[]; observations: readonly ConsumerObservation[]; closures: readonly TaskClosure[];
  uses?: readonly LiveUseRecord[] | undefined;
  agentKey(assignment: TaskSessionAssignment): string;
}): ProgressEvent[] {
  const events: ProgressEvent[] = [];
  const revisions = input.revisions ? [...input.revisions].sort((a, b) => a.version - b.version) : [];
  // Closing a Task writes two records at the same instant: the revision that sets it done and the closure. They are one event to the reader (关闭了任务),
  // so the revision is left out where a closure names it, or was written at the very same time.
  const closedRevisions = new Set(input.closures.map(item => item.taskRevisionId));
  const closedAt = new Set(input.closures.map(item => item.createdAt));
  revisions.forEach((revision, index) => {
    if (index === 0) events.push({ key: `revision:${revision.id}`, at: revision.createdAt, who: { kind: "actor", actorId: revision.actorId }, text: "新建了任务" });
    else if (revision.state === "done" && (closedRevisions.has(revision.id) || closedAt.has(revision.createdAt))) return;
    else if (revision.state !== revisions[index - 1]!.state)
      events.push({ key: `revision:${revision.id}`, at: revision.createdAt, who: { kind: "actor", actorId: revision.actorId }, text: `把任务改为“${taskStateLabel[revision.state] ?? revision.state}”` });
  });
  for (const item of input.assignments ?? []) {
    const key = input.agentKey(item);
    if (item.state === "assigned") events.push({ key: `assignment:${item.version}`, at: item.updatedAt, who: { kind: "actor", actorId: item.actorId }, text: "分派给", object: { key } });
    else if (item.state === "accepted") events.push({ key: `assignment:${item.version}`, at: item.ack?.at ?? item.updatedAt, who: { kind: "agent", key },
      text: item.ack?.method === "lead-observed" ? "接手了（负责人观察到）" : "接受了这项任务" });
    else events.push({ key: `assignment:${item.version}`, at: item.updatedAt, who: { kind: "actor", actorId: item.actorId }, text: "释放了分派" });
  }
  byTime(input.deliveries).forEach((delivery, index) => events.push({ key: `delivery:${delivery.id}`, at: delivery.createdAt,
    who: { kind: "actor", actorId: delivery.submittedByActorId ?? delivery.actorId }, text: `交付了第 ${index + 1} 份成果${delivery.technicalResult === "failed" ? "，技术检查未通过" : ""}` }));
  for (const item of input.observations)
    events.push({ key: `observation:${item.id}`, at: item.createdAt, who: { kind: "actor", actorId: item.observer }, text: `验收：${useWord[item.result]}` });
  for (const item of input.uses ?? [])
    events.push({ key: `use:${item.id}`, at: item.createdAt, who: { kind: "actor", actorId: item.actorId },
      text: `在${item.where}真用记了“${item.result === "good" ? "好" : "不好"}”：${item.seen.replace(/[。.！!]+$/u, "")}` });
  for (const item of input.closures)
    events.push({ key: `closure:${item.id}`, at: item.createdAt, who: { kind: "actor", actorId: item.actorId },
      text: item.deliveryId ? "关闭了任务，记录验收已满足" : "关闭了任务（凭决定，没有交付）" });
  // Two independent commands' own clocks can land on the same millisecond — not a designed case, but a real one:
  // fed a same-millisecond delivery/observation/closure, the old tiebreak (the key's kind prefix, alphabetically)
  // read 关闭 before 交付 before 验收, which is backwards (a closure cannot precede what it closes). Ties now break
  // by the workflow's own causal order instead; a tie within one kind (e.g. two closures at the same instant)
  // still falls back to the key so the sort stays total and stable.
  const causalRank: Record<string, number> = { revision: 0, assignment: 1, delivery: 2, observation: 3, use: 4, closure: 5 };
  return events.sort((a, b) => a.at.localeCompare(b.at) || causalRank[a.key.split(":", 1)[0]!]! - causalRank[b.key.split(":", 1)[0]!]! || a.key.localeCompare(b.key));
}

/** Open Tasks whose prerequisites include this one, from the open-work index; in the order the index lists them, never ranked here. */
export function dependentsOf(taskId: string, items: readonly LeaderWorkTask[]): LeaderWorkTask[] {
  return items.filter(item => item.taskId !== taskId && Array.isArray(item.dependencies) && item.dependencies.some(dependency => dependency.taskId === taskId));
}

export interface MilestoneSpan {
  /** `MM-DD` of the day it was set, or null when that is not read. */
  setLabel: string | null;
  /** `MM-DD` of the due date, or null when none is registered. */
  dueLabel: string | null;
  /** How much of the span from set to due has passed, 0–100; null when either end is missing (the track is drawn dashed). */
  percent: number | null;
  /** Days until the due date (negative: past it); null without a due date. */
  daysLeft: number | null;
  /** 还有 9 天, 今天到期, 已过 3 天, or 没有登记到期日. */
  words: string;
  /** Everything in words, for a screen reader. */
  label: string;
}

const monthDay = (at: number) => { const d = new Date(at); return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
/** A calendar date (YYYY-MM-DD) as the reader's local midnight; NaN when it is not one. */
const localDay = (day: string | null | undefined) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? "");
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime() : Number.NaN;
};

/** A milestone as a span of days: from the day it was set to its due date, with today on it. */
export function milestoneSpan(setAt: string | null | undefined, dueOn: string | null | undefined, now: number): MilestoneSpan {
  const due = localDay(dueOn);
  const set = setAt ? Date.parse(setAt) : Number.NaN;
  const setLabel = Number.isFinite(set) ? monthDay(set) : null;
  if (!Number.isFinite(due)) return { setLabel, dueLabel: null, percent: null, daysLeft: null, words: "没有登记到期日", label: `里程碑${setLabel ? `从 ${setLabel} 定下，` : ""}没有登记到期日` };
  const dueLabel = monthDay(due);
  const daysLeft = calendarDaysBetween(now, due);
  const words = daysLeft > 0 ? `还有 ${daysLeft} 天` : daysLeft === 0 ? "今天到期" : `已过 ${-daysLeft} 天`;
  const percent = Number.isFinite(set) && due > set ? Math.max(0, Math.min(100, ((now - set) / (due - set)) * 100)) : null;
  const passed = setLabel ? calendarDaysBetween(set, now) : null;
  const label = `${setLabel ? `从 ${setLabel} 定下` : "定下的日子没有读到，"}到 ${dueLabel} 到期${passed !== null && passed >= 0 ? `，已过 ${passed} 天` : ""}，${daysLeft < 0 ? `到期日已过 ${-daysLeft} 天` : words}`;
  return { setLabel, dueLabel, percent, daysLeft, words, label };
}
