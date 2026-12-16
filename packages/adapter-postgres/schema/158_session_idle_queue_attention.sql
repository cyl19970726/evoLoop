ALTER TABLE session_attention DROP CONSTRAINT session_attention_check;
ALTER TABLE session_attention ADD CONSTRAINT session_attention_check CHECK (
  (task_id IS NOT NULL AND task_revision_id IS NOT NULL) OR
  (task_id IS NULL AND task_revision_id IS NULL AND cause IN
    ('recovery_blocked','message_unknown','queue_overdue','connection_unavailable','idle_queue'))
);
ALTER TABLE session_stall_incident ADD COLUMN cause_queue_entry_id uuid;

-- Discovery, workbench reads and the delivery claim use the same eligibility and onset.
CREATE VIEW session_idle_queue_signal AS
  SELECT r.project_id,r.session_id,r.state AS session_state,r.native_thread_id,
    'idle_queue'::text AS cause,r.session_id AS source_id,4 AS priority,m.message_id,head.entry_id,
    -- Work that was queued behind a live Run or message gets a fresh window when it ends.
    GREATEST(LEAST(m.created_at,head.appended_at),r.created_at,g.updated_at,
      CASE WHEN pg_input_is_valid(o.projection->'currentTurn'->>'terminalObservedAt', 'timestamptz')
        THEN (o.projection->'currentTurn'->>'terminalObservedAt')::timestamptz END,
      (SELECT max(w.updated_at) FROM runtime_run w WHERE w.project_id=r.project_id AND w.session_id=r.session_id),
      (SELECT max(p.updated_at) FROM session_message_processing p WHERE p.project_id=r.project_id AND p.session_id=r.session_id),
      (SELECT max(e.at) FROM session_line_event e WHERE e.project_id=r.project_id AND e.session_id=r.session_id
        AND e.kind IN ('entry.starting','entry.confirmationRequested','entry.confirmed','entry.started','entry.runEnded'))
    ) AS started_at
  FROM runtime_session r
  LEFT JOIN session_recovery_gate g USING(project_id,session_id)
  LEFT JOIN session_native_observation o ON o.project_id=r.project_id AND o.session_id=r.session_id
    AND o.thread_id=r.native_thread_id AND o.freshness='live'
  -- Match the queue head and ordinary message candidates in session-dispatch-order.ts.
  LEFT JOIN LATERAL (
    SELECT e.entry_id,e.state,e.appended_at FROM session_line_entry e
    WHERE e.project_id=r.project_id AND e.session_id=r.session_id AND e.state IN ('queued','starting')
    ORDER BY (e.state='starting') DESC,e.position,e.entry_id LIMIT 1
  ) head ON true
  LEFT JOIN LATERAL (
    SELECT m.message_id,m.created_at FROM session_message m
    WHERE m.project_id=r.project_id AND m.session_id=r.session_id
      AND m.target_kind='owned' AND m.state='queued' AND m.blocked_reason IS NULL
      AND (m.superseded_at IS NULL OR m.superseded_confirmed_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM session_line_entry own
        WHERE own.project_id=m.project_id AND own.session_id=m.session_id AND own.message_id=m.message_id)
    ORDER BY m.created_at,m.message_id LIMIT 1
  ) m ON true
  WHERE r.state='ready' AND COALESCE(g.phase,'open')='open'
    AND (m.message_id IS NOT NULL OR head.state='queued')
    AND NOT EXISTS (SELECT 1 FROM runtime_run w WHERE w.project_id=r.project_id AND w.session_id=r.session_id
      AND w.state IN ('requested','dispatching','running','unknown'))
    AND NOT EXISTS (SELECT 1 FROM session_message_processing p WHERE p.project_id=r.project_id AND p.session_id=r.session_id
      AND p.state IN ('dispatching','running','unknown'))
    AND (o.projection->'currentTurn'->>'status') IS DISTINCT FROM 'inProgress';

CREATE OR REPLACE FUNCTION session_stall_is_current(incident session_stall_incident) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT incident.resolved_at IS NULL AND CASE WHEN incident.cause='idle_queue' THEN EXISTS (
    SELECT 1 FROM session_idle_queue_signal s
      WHERE s.project_id=incident.project_id AND s.session_id=incident.session_id
        AND s.started_at=incident.started_at
        AND s.message_id IS NOT DISTINCT FROM incident.cause_message_id
        AND s.entry_id IS NOT DISTINCT FROM incident.cause_queue_entry_id
  ) ELSE EXISTS (
    SELECT 1 FROM session_stall_signal s
      WHERE s.project_id=incident.project_id AND s.session_id=incident.session_id
        AND s.source_id=incident.source_id AND s.started_at=incident.started_at
  ) END
$$;
