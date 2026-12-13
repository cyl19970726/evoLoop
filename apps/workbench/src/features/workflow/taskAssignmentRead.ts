import { useProjectQuery } from "../../shared/query";
import { sessionClient } from "../../shared/sessionClient";

/** The task's current assignment (same key as the right column). */
export function useAssignment(projectId: string, taskId: string) {
  return useProjectQuery(projectId, ["task", taskId, "assignment"], async signal => {
    const value = await sessionClient("", projectId).assignment(taskId, signal);
    if (value && (value.projectId !== projectId || value.taskId !== taskId)) throw new Error("分派响应与当前任务不符");
    return value;
  });
}

/** Every version of the Task's assignment (assigned, accepted, released); 当前工作 builds its timeline from the same read. */
export function useAssignmentHistory(projectId: string, taskId: string, enabled = true) {
  return useProjectQuery(projectId, ["task", taskId, "assignment-history"], async signal => {
    const value = await sessionClient("", projectId).assignmentHistory(taskId, undefined, signal);
    if (!Array.isArray(value?.items)) throw new Error("分派记录响应格式不符");
    return value;
  }, { enabled });
}
