-- A daily copy goes to the Session of a Role by what was accepted of it last: while a revision waits to be accepted (candidate or
-- deferred) it changes nothing, as in `standingRevisionSql` (packages/adapter-postgres/src/roles.ts). The rest of the view is as migration
-- 134 wrote it, column for column.
CREATE OR REPLACE VIEW task_timing_dispatch_target AS
SELECT d.project_id, d.task_id, d.actor_id, t.version AS task_version, s.authorized_role_id AS role_id,
       s.root_task_id, b.planned_at_utc, target.session_id
FROM task_timing_dispatch d
JOIN task_timing b USING (project_id, task_id)
JOIN task_timing_series s USING (project_id, series_id)
JOIN task t USING (project_id, task_id)
JOIN role_definition role ON role.project_id=d.project_id AND role.role_id=s.authorized_role_id
JOIN LATERAL (
  SELECT standing_rev.proposal FROM role_revision standing_rev
  WHERE standing_rev.project_id=role.project_id AND standing_rev.role_id=role.role_id
    AND (role.state IN ('trial','active') AND standing_rev.revision_id=role.current_revision_id
      OR role.state IN ('candidate','deferred') AND standing_rev.state IN ('trial','active'))
  ORDER BY standing_rev.version DESC LIMIT 1
) rev ON true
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
WHERE rev.proposal->>'templateKey' IS DISTINCT FROM 'lead'
  AND t.state='todo' AND t.owner=s.authorized_role_id::text AND s.authorized_actor_id=d.actor_id
  AND NOT EXISTS (SELECT 1 FROM session_line_entry e WHERE e.project_id=d.project_id AND e.task_id=d.task_id)
  AND NOT EXISTS (SELECT 1 FROM runtime_run r WHERE r.project_id=d.project_id AND r.task_id=d.task_id);
