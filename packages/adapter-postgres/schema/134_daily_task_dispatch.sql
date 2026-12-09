-- Only a newly observed daily slot asks for dispatch. Upgrading does not replay historical work.
CREATE TABLE task_timing_dispatch (
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  actor_id text NOT NULL,
  PRIMARY KEY (project_id, task_id),
  FOREIGN KEY (project_id, task_id) REFERENCES task_timing(project_id, task_id)
);

ALTER TABLE session_line_entry DROP CONSTRAINT session_line_entry_source_check;
ALTER TABLE session_line_entry ADD CONSTRAINT session_line_entry_source_check
  CHECK (source IN ('leader', 'schedule', 'rework', 'task_timing'));

-- A registered direct list is authoritative, including an empty list. With no list, a Role with
-- exactly one live managed Session is unambiguous. Being busy does not change the destination.
CREATE VIEW task_timing_dispatch_target AS
SELECT d.project_id, d.task_id, d.actor_id, t.version AS task_version, s.authorized_role_id AS role_id,
       s.root_task_id, b.planned_at_utc, target.session_id
FROM task_timing_dispatch d
JOIN task_timing b USING (project_id, task_id)
JOIN task_timing_series s USING (project_id, series_id)
JOIN task t USING (project_id, task_id)
JOIN role_definition role ON role.project_id=d.project_id AND role.role_id=s.authorized_role_id
JOIN role_revision rev ON rev.project_id=role.project_id AND rev.role_id=role.role_id AND rev.revision_id=role.current_revision_id
LEFT JOIN task_session_assignment a ON a.project_id=d.project_id AND a.task_id=d.task_id AND a.state<>'released'
LEFT JOIN direct_dispatch_list l ON l.project_id=d.project_id AND l.role_id=s.authorized_role_id
JOIN LATERAL (
  SELECT r.session_id FROM runtime_session r
  WHERE r.project_id=d.project_id AND r.role_id=t.owner AND r.state='ready'
    AND (a.task_id IS NULL OR (a.target_kind='owned' AND a.target_id=r.session_id))
    AND CASE WHEN l.role_id IS NOT NULL THEN r.session_id=ANY(l.session_ids)
      WHEN a.task_id IS NOT NULL THEN true
      ELSE (SELECT count(*) FROM runtime_session peer WHERE peer.project_id=r.project_id
        AND peer.role_id=r.role_id AND peer.state<>'closed')=1 END
  ORDER BY array_position(l.session_ids,r.session_id) LIMIT 1
) target ON true
WHERE role.state IN ('trial','active') AND rev.proposal->>'templateKey' IS DISTINCT FROM 'lead'
  AND t.state='todo' AND t.owner=s.authorized_role_id::text AND s.authorized_actor_id=d.actor_id
  AND NOT EXISTS (SELECT 1 FROM session_line_entry e WHERE e.project_id=d.project_id AND e.task_id=d.task_id)
  AND NOT EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=d.project_id AND r.task_id=d.task_id);
