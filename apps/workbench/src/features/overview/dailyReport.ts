import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { StageProjectionStage } from "@evoloop/contracts/stage-projection";
import type { TaskAttentionFollowUp } from "@evoloop/contracts";
import { dayNumberOf, plainLine } from "./todayPresentation";

export const isOpenWork = (item: LeaderWorkTask) => item.taskState === "todo" || item.taskState === "in_progress";

export function reportText(value: string | null | undefined): string {
  return plainLine(value ?? "")
    .replace(/https?:\/\/[^\s。，；）]+/gu, "")
    .replace(/(?:\b(?:task|document|delivery|run):)?\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/giu, "")
    .replace(/\b(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b|\b\d{40,64}\b/giu, "")
    .replace(/\b(?:stage_overdue|activity_without_progress|observation_gap|awaiting_[a-z_]+|in_progress|notUsed|used|todo)\b/gu, "")
    .replace(/\x60/gu, "").replace(/\s+/gu, " ").trim();
}

export function goalDigest(outcome: string | undefined, todayKey: string) {
  const goal = reportText(outcome);
  // The Goal record has no due-date field. Accept only an unambiguous date stated as its opening deadline.
  const due = /^(?:到|截至)\s*(\d{4}-\d{2}-\d{2})(?=[\s，、。])/u.exec(goal)?.[1];
  const finish = dayNumberOf(due), today = dayNumberOf(todayKey);
  const days = finish !== null && today !== null ? finish - today : null;
  return {
    outcome: goal.split(/[。：；！？]/u, 1)[0]?.replace(/^(?:到|截至)\s*\d{4}-\d{2}-\d{2}[，、\s]*/u, "").trim(),
    deadline: days === null ? "目标到期日未登记" : `目标 ${due} 到期（${days > 0 ? `还有 ${days} 天` : days === 0 ? "今天到期" : `已过 ${-days} 天`}）`,
  };
}

export type WorkWait =
  | { kind: "task"; id: string; title?: string; nextCheckAt?: string | null }
  | { kind: "time"; at: string };

export function currentWait(item: LeaderWorkTask, followUp: TaskAttentionFollowUp | null | undefined, executeAt: string | undefined, now: number): WorkWait | null {
  if (!isOpenWork(item)) return null;
  const current = followUp?.taskRevisionId === item.currentRevisionId && followUp.taskId === item.taskId ? followUp : null;
  if (item.reader?.kind === "followed" && item.reader.nextTask.state === "open")
    return { kind: "task", ...item.reader.nextTask, nextCheckAt: item.reader.nextCheckAt };
  const futureAt = [current?.nextCheckAt, executeAt].find(at => at && Date.parse(at) > now);
  const waitingFor = item.timing?.current.waitingFor;
  const dependency = item.dependencies.find(entry => !entry.acceptanceSatisfied);
  const target = item.waitingTask?.taskId ?? (item.responsible.kind === "task" ? item.responsible.id : null) ??
    (waitingFor?.kind === "task" ? waitingFor.id : null) ?? (item.phase === "blocked" ? dependency?.taskId : null);
  if (target && item.reader?.kind !== "followed" && item.waitingTask?.state !== "done" && item.waitingTask?.state !== "cancelled")
    return { kind: "task", id: target, nextCheckAt: futureAt };
  if (current?.decision === "waiting" && current.waitingOn?.kind === "task" && current.waitingOn.id)
    return { kind: "task", id: current.waitingOn.id, nextCheckAt: futureAt };
  return futureAt ? { kind: "time", at: futureAt } : null;
}

export type DailyWork = { item: LeaderWorkTask; wait: WorkWait | null; verified: boolean };

/** The milestone has no separate review-owner field. Use an explicit current handoff in its registered check method. */
export function milestoneReviewInitiator(stage: StageProjectionStage): string | null {
  const { closed, total } = stage.tasks;
  if (stage.state !== "active" || stage.latestReview || total === 0 || closed !== total) return null;

  const instructions = stage.checkMethod?.split(/(?:样本|算到了|算没到)\s*[：:]/u, 1)[0] ?? "";
  const initiators = new Set<string>();
  for (const sentence of instructions.split(/[。！？；\n]/u)) {
    const clause = sentence.trim().replace(/^(?:谁查|回看安排)\s*[：:]\s*/u, "");
    const subject =
      /^(?:本次|此次|本轮)回看[，,]?\s*由\s*(.+?)\s*(?:负责|牵头)?\s*(?:发起|启动)$/u.exec(clause)?.[1] ??
      /^(?:本次|此次|本轮)回看[，,]\s*(.+?)\s*(?:负责|牵头)\s*(?:发起|启动)$/u.exec(clause)?.[1] ??
      /^(?:由\s*)?(.+?)\s*(?:负责|牵头)?\s*(?:发起|启动)\s*(?:本次|此次|本轮)回看$/u.exec(clause)?.[1];
    const label = subject?.trim();
    if (!label || !/^[\p{L}\p{N} ·]{1,40}$/u.test(label) || reportText(label) !== label) continue;
    // An earlier, proposed or conditional arrangement does not identify the current initiator.
    if (/上次|上轮|此前|之前|曾经|历史|原定|如果|若|可能|可以|暂定|待定|待登记|未登记|尚未|拟由|建议|计划|或|谁|何人|哪[个位]|不由|不负责|不再|无需|无须|(?:不|未)$/.test(label)) continue;
    initiators.add(label);
  }
  return initiators.size === 1 ? initiators.values().next().value ?? null : null;
}

export function milestoneStatus(stage: StageProjectionStage, rows: readonly DailyWork[], complete: boolean) {
  if (stage.status === "achieved") return "已达成";
  const { closed, total } = stage.tasks;
  if (total > 0 && closed === total || complete && rows.length > 0 &&
    rows.every(({ item, wait }) => item.delivery?.technicalResult === "passed" && item.reader?.kind === "followed" && wait?.kind === "task"))
    return "做完，等回看";
  if (total === 0 || (complete && rows.length > 0 && rows.every(({ item, wait }) => !wait &&
    (item.phase === "unassigned" || item.phase === "ready") && item.assignment?.state !== "accepted")))
    return "没人接";
  return !complete && !rows.length ? "状态未登记" : "在做";
}
