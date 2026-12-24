/** What waits for the person, in the order to see to it, and how long it has waited. */
import type { TaskDetail } from "@evoloop/contracts";
import type { DecisionItem, DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { GoalMap, GoalMapTask } from "../../../shared/goal-map";
import { askedNow, waitingCount } from "../../../shared/team";
import type { Pending } from "../agent/Question";

export type Waiting =
  | Pending
  /** Something the client cannot answer itself yet: it is shown, and dealt with in the workbench. */
  | { kind: "other"; item: Exclude<DecisionItem, { kind: "decision_request" }> };

export const waitingId = (waiting: Waiting): string => waiting.kind === "turn" ? waiting.question.id : waiting.item.id;
export const waitingTitle = (waiting: Waiting): string => waiting.kind === "turn" ? waiting.question.questions[0]?.question ?? waiting.question.title
  : waiting.kind === "decision" ? waiting.item.readerBrief?.question ?? waiting.item.title : waiting.item.title;
export const waitingSince = (waiting: Waiting): string => waiting.kind === "turn" ? waiting.question.at : waiting.item.at;
export const waitingSession = (waiting: Waiting): string | null => waiting.kind === "turn" ? waiting.question.sessionId : waiting.kind === "decision" ? waiting.item.sessionId ?? null : null;

/**
 * The Tasks that wait for the person and are not already on the list: those the goal map says wait for them, without the ones a decision or
 * a question about them is listed for. 今天 and the number beside it both come from here. A question a Turn stopped to ask names no Task, so
 * it takes none off the list.
 */
export function waitingTasks(map: GoalMap | null | undefined, decisions: DecisionsForMe | null | undefined): GoalMapTask[] {
  const listed = new Set((decisions?.items ?? []).flatMap(item => (item.kind === "task_question" || item.kind === "decision_request") && item.taskId ? [item.taskId] : []));
  // The longest wait first; one the service gives no time for comes last.
  return (map?.tasks ?? []).filter(task => task.place === "waiting_you" && !listed.has(task.id)).sort((a, b) => (a.since ?? "9999").localeCompare(b.since ?? "9999"));
}

interface Reading<T> { data: T | null; freshness: "current" | "checking" | "saved" | "failed" }
/**
 * The Tasks to list, given those listed before. The two readings arrive one after the other, and either alone misleads: the map that is in
 * first may hold a Task whose decision is still on its way, and the decisions may be in without the question just answered while the map is
 * from before the answer. So a Task is added only when the decisions are not being read and the map is the newest; until then what was
 * listed stays, less what is listed as a decision now. The first list waits for both to be read or to be known not to be. Null: not yet.
 */
export function settledTasks(before: readonly string[] | undefined, decisions: Reading<DecisionsForMe>, map: Reading<GoalMap>): GoalMapTask[] | null {
  const all = waitingTasks(map.data, decisions.data);
  if (decisions.freshness !== "checking" && (before ? map.freshness === "current" : map.freshness !== "checking")) return all;
  return before ? all.filter(task => before.includes(task.id)) : null;
}

/**
 * What to say where the Tasks that wait could not be read, or not all of them, or not now: the list without them must not pass for the whole.
 * `old`: the last reading of the map is not the newest (trust.ts). Null: read, or still being read for the first time.
 */
export function tasksUnread(read: { data: GoalMap | null; freshness: string; error?: { code: string } | null }, old: boolean): string | null {
  if (read.data) return old ? "任务里等你的没读到最新的" : read.data.truncated ? "任务太多，等你的可能没有列全" : null;
  if (read.error?.code === "HTTP_404") return "服务版本旧，任务里等你的读不到，这里只列决定和提问";
  if (read.error?.code === "FORBIDDEN") return "没有权限看任务，这里只列决定和提问";
  return read.freshness === "saved" ? "离线，任务里等你的还没读过" : read.freshness === "failed" ? "没读到任务里等你的" : null;
}

/**
 * Whether a number may be given of what waits: all of it was read. A service that has no goal map is counted as before it had one.
 * `tasks`: null while the first list is not there yet.
 */
export function countable(decisions: DecisionsForMe | null, tasks: GoalMapTask[] | null, map: { data: GoalMap | null; error?: { code: string } | null }, old: { decisions: boolean; map: boolean }): boolean {
  if (!decisions || old.decisions || !tasks) return false;
  return map.data ? !old.map && !map.data.truncated : map.error?.code === "HTTP_404" || map.error?.code === "FORBIDDEN";
}

/** The number beside 今天: the decisions and questions listed, the Tasks listed with them, and the stops to end. Null: none is given. */
export const todayCount = (decisions: DecisionsForMe | null, tasks: GoalMapTask[] | null, map: { data: GoalMap | null; error?: { code: string } | null }, old: { decisions: boolean; map: boolean }, stops: number): number | null =>
  countable(decisions, tasks, map, old) ? waitingCount(decisions!) + tasks!.length + stops : null;

export type Asked = "验收" | "关闭" | "接手" | "核对";
/**
 * What a Task that waits for the person waits for them to do, from its own record. The goal map says that it waits, not what for. Null: the
 * record does not show it, and then no word is put there.
 */
export function askedOf(detail: Pick<TaskDetail, "task" | "revision" | "proposal" | "deliveries" | "observations" | "personalHandoff">, me: string): Asked | null {
  const delivery = detail.deliveries?.at(-1);
  if (delivery && delivery.taskRevisionId === detail.revision.id) {
    const seen = (detail.observations ?? []).filter(item => item.deliveryId === delivery.id && item.observer === detail.proposal?.consumer)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
    return seen?.result === "used" ? "关闭" : "验收";
  }
  const handoff = detail.personalHandoff;
  if (handoff?.recipientActorId === me && handoff.state === "assigned") return "接手";
  if (handoff?.assignedBy === me && (handoff.state === "submitted" || handoff.state === "returned")) return "核对";
  return null;
}

/** A Turn that stopped to ask holds its agent, so it comes first; then what runs out soonest; then what has waited longest. */
export function waitingInOrder(decisions: DecisionsForMe): Waiting[] {
  const rank = (item: Waiting) => item.kind === "turn" ? 0 : item.kind === "decision" ? 1 : 2;
  const due = (item: Waiting) => item.kind === "decision" && item.item.expiresAt ? item.item.expiresAt : "9999";
  const all: Waiting[] = [
    ...askedNow(decisions).map(question => ({ kind: "turn" as const, question })),
    ...decisions.items.map((item): Waiting => item.kind === "decision_request" ? { kind: "decision", item } : { kind: "other", item }),
  ];
  return all.sort((a, b) => rank(a) - rank(b) || due(a).localeCompare(due(b)) || waitingSince(a).localeCompare(waitingSince(b)));
}

export function since(at: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(at)) / 60_000));
  return minutes < 1 ? "不到 1 分钟" : minutes < 60 ? `${minutes} 分钟` : minutes < 24 * 60 ? `${Math.floor(minutes / 60)} 小时` : `${Math.floor(minutes / 1440)} 天`;
}

/**
 * The one number of a goal: how many of its Tasks were used for real, of all that were not cancelled. A service that does not say
 * that gives how many are done instead, and the word beside the number says which it is. Null: the goal has no stage.
 */
export function progressOf(stages: ReadonlyArray<{ tasks: { closed: number; total: number; cancelled?: number; usedForReal?: number } }> | undefined):
  { word: "真用过" | "办完"; count: number; total: number } | null {
  if (!stages) return null;
  // Absent is not zero. A Task can be used before it is closed, so the two numbers are not parts of each other.
  const used = stages.every(({ tasks }) => tasks.usedForReal !== undefined);
  return stages.reduce((sum, { tasks }) => ({ word: sum.word, count: sum.count + (used ? tasks.usedForReal! : tasks.closed - (tasks.cancelled ?? 0)), total: sum.total + tasks.total - (tasks.cancelled ?? 0) }),
    { word: used ? "真用过" as const : "办完" as const, count: 0, total: 0 });
}
