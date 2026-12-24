-- The Runs of one Task, newest first: what the Task list asks once per Task for its latest Run. The only index naming the Task for every state had
-- run_id between project_id and task_id, so each of those lookups read the project's whole range of it.
CREATE INDEX runtime_run_task_created_idx ON runtime_run(project_id,task_id,created_at DESC,run_id DESC);
