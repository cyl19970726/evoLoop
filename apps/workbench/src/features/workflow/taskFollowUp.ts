import { taskOpinionHandoff, type TaskAttentionFollowUp, type TaskDetail, type TaskReaderState } from "@evoloop/contracts";

export function currentFollowUpTask(detail: TaskDetail, reader: TaskReaderState | null | undefined,
  followUp: TaskAttentionFollowUp | null | undefined): Extract<TaskReaderState, { kind: "followed" }> | null {
  if (reader !== undefined) return reader?.kind === "followed" ? reader : null;
  if (detail.proposal?.acceptanceMode !== "human_required" || detail.task.state !== "in_progress") return null;
  const handoff = taskOpinionHandoff(detail.task.id, detail.task.currentRevisionId, followUp, detail.deliveries?.at(-1)?.createdAt);
  if (!handoff || handoff.evidence.taskId !== handoff.nextTaskId) return null;
  return { kind: "followed", summary: handoff.summary, evidence: handoff.evidence, nextCheckAt: handoff.nextCheckAt,
    nextTask: { id: handoff.nextTaskId, title: "打开后续任务", owner: "", state: "open" } };
}
