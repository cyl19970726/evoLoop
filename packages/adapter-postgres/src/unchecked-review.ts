/**
 * SQL of `sendsNothingBack` (contracts): the observation `alias` is not used yet only because something could not be checked, so the
 * author has nothing to change. A Task pinned to a Flow keeps its Flow's answer. Read through jsonb because the work index also reads
 * schemas older than the per-condition, verdict and Flow columns.
 */
export const uncheckedOnlySql = (alias: string) => `(${alias}.result='notUsed' AND to_jsonb(${alias})->>'review_verdict' IS NULL
  AND to_jsonb(${alias})->'condition_review'->>'outsideConditions' IS NULL
  AND jsonb_path_exists(to_jsonb(${alias}),'$.condition_review.results[*] ? (@.result=="notChecked")')
  AND NOT jsonb_path_exists(to_jsonb(${alias}),'$.condition_review.results[*] ? (@.result=="failed")')
  AND NULLIF((SELECT to_jsonb(pinned)->>'flow_name' FROM task_proposal pinned JOIN task_revision pinned_at ON pinned_at.project_id=pinned.project_id
    AND pinned_at.task_id=pinned.task_id AND pinned_at.revision_id=pinned.task_revision_id
    WHERE pinned.project_id=${alias}.project_id AND pinned.task_id=${alias}.task_id ORDER BY pinned_at.version DESC LIMIT 1),'') IS NULL)`;
