/**
 * SQL: the changes of a prerequisite (`leader_work_change.entity_kind`) that a Task waiting for it is looked at again for. The one list: the
 * work index says by it that a review no longer stands, and the Leader notices by it whether a waiting Task still has to be announced.
 */
export const PREREQUISITE_CHANGE_KINDS_SQL = "('task','closure','queue','handover','live_use')";

/** SQL: changes that affect a Task itself, or the current acceptance state of its direct prerequisites. */
export function relatedTaskChangeScope(projectColumn: string, taskColumn: string, changeAlias: string): string {
  return `(
    ${changeAlias}.task_id=${taskColumn}
    OR (
      ${changeAlias}.entity_kind IN ${PREREQUISITE_CHANGE_KINDS_SQL}
      AND EXISTS (
        SELECT 1 FROM task_dependency related_dependency
        WHERE related_dependency.project_id=${projectColumn}
          AND related_dependency.task_id=${taskColumn}
          AND related_dependency.depends_on_task_id=${changeAlias}.task_id
      )
    )
  )`;
}
