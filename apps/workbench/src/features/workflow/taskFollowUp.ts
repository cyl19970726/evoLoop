import type { TaskAttentionFollowUp, TaskDetail } from "@evoloop/contracts";


const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const fixedFollowUpTask = new RegExp("^task:(" + uuid + ")@(" + uuid + ")$", "i");

/** Only a recorded handoff to a concrete Task with a matching fixed reference can replace the page's next action. */
export function currentFollowUpTask(detail: TaskDetail, followUp: TaskAttentionFollowUp | null | undefined) {
  if (detail.proposal?.acceptanceMode !== "human_required" || detail.task.state !== "in_progress" ||
      !followUp || followUp.taskId !== detail.task.id || followUp.taskRevisionId !== detail.task.currentRevisionId ||
      followUp.decision !== "acted" || followUp.waitingOn?.kind !== "task" || !followUp.evidenceRef) return null;
  const evidence = fixedFollowUpTask.exec(followUp.evidenceRef);
  if (!evidence || evidence[1] !== followUp.waitingOn.id || evidence[1] === detail.task.id) return null;
  return { taskId: evidence[1]!, revisionId: evidence[2]!, summary: followUp.actionTaken.split(/(?<=[。！？])\s*|\r?\n/, 1)[0]! };
}
