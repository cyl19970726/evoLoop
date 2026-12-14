ALTER TABLE task_handoff_revision DROP CONSTRAINT task_handoff_revision_state_check,
  ADD COLUMN delivery_id uuid,
  ADD CONSTRAINT task_handoff_revision_state_check CHECK (state IN ('assigned','accepted','returned','submitted','released','reviewed')),
  ADD CONSTRAINT task_handoff_review_delivery CHECK ((state='reviewed') = (delivery_id IS NOT NULL)),
  ADD FOREIGN KEY(project_id, delivery_id) REFERENCES delivery(project_id, delivery_id);

-- A closed task may already have been reopened. Retire its old assignment once,
-- keeping the original response and every historic version immutable.
INSERT INTO task_handoff_revision(project_id,task_id,task_revision_id,version,team_version,
  recipient_actor_id,assigned_by,actor_id,state,note,at)
SELECT h.project_id,h.task_id,h.task_revision_id,h.version+1,h.team_version,h.recipient_actor_id,
  h.assigned_by,closed.actor_id,'released','任务已关闭或取消，收回原交接',closed.created_at
FROM (SELECT DISTINCT ON (project_id,task_id) * FROM task_handoff_revision ORDER BY project_id,task_id,version DESC) h
JOIN task_revision src ON (src.project_id,src.task_id,src.revision_id)=(h.project_id,h.task_id,h.task_revision_id)
JOIN LATERAL (SELECT r.actor_id,r.created_at FROM task_revision r
  WHERE r.project_id=h.project_id AND r.task_id=h.task_id AND r.version>src.version AND r.state IN ('done','cancelled')
  ORDER BY r.version LIMIT 1) closed ON true
WHERE h.state IN ('assigned','accepted');
