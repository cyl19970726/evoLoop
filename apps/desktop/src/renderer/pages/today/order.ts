/** What waits for the person, in the order to see to it, and how long it has waited. */
import type { DecisionItem, DecisionsForMe } from "@evoloop/contracts/decision-requests";
import { askedNow } from "../../../shared/team";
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
 * How far a goal's stages are: done Tasks of all that were not cancelled. The service counts a cancelled Task as closed; its
 * `cancelled` count, when it gives one, comes out of both numbers. Null: the goal has no stage.
 */
export function finishedOf(stages: ReadonlyArray<{ tasks: { closed: number; total: number; cancelled?: number } }> | undefined): { closed: number; total: number } | null {
  if (!stages) return null;
  return stages.reduce((sum, { tasks }) => ({ closed: sum.closed + tasks.closed - (tasks.cancelled ?? 0), total: sum.total + tasks.total - (tasks.cancelled ?? 0) }), { closed: 0, total: 0 });
}
