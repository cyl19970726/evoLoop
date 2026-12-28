-- A spent quota pauses the account it belongs to, not the whole engine (docs/architecture/session-runtime.md): one engine can reach the models of
-- several accounts through a gateway, and those of another account still answer. The part of a model's name before the slash is the account; all names
-- without one are the engine's own. A rejected login pauses the whole engine as before.

-- '' is the engine's own account, also for a Session that names no model.
CREATE FUNCTION model_account(model text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE WHEN strpos(model,'/')>1 THEN split_part(model,'/',1) ELSE '' END $$;

-- account: null is the whole engine, which is also what every pause from before this one is. model: what the failed Turn was asked with; the system
-- tries that one.
ALTER TABLE runtime_provider_hold ADD COLUMN account text, ADD COLUMN model text;
DROP INDEX runtime_provider_hold_active;
CREATE UNIQUE INDEX runtime_provider_hold_active ON runtime_provider_hold(project_id,provider,account) NULLS NOT DISTINCT WHERE state='held';

-- The quota was spent before the Turn did anything: the engine had the model before sum up what was said (QUOTA_SPENT_SUMMING_UP of the contracts). What a
-- message or a Run keeps of its failure says so.
CREATE FUNCTION spent_summing_up(failure text) RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT COALESCE(strpos(failure,'while the conversation was being summed up')>0,false) $$;

-- The model a Turn begun at `began` was asked with: that of the revision that stood when it was taken up, since a change while it runs is a later one. With
-- `summing` it got no further than that summing up, which is the work of the model before: the one of the newest Turn before it that got further. A message
-- or a Run no Turn was begun for asked nothing. Null: the engine's own default, which is what a revision without a model says too.
CREATE FUNCTION turn_model(project uuid, session uuid, began timestamptz, summing boolean) RETURNS text LANGUAGE sql STABLE
  AS $$ SELECT x.model FROM (SELECT r.version,r.model FROM session_execution_profile_revision r WHERE r.project_id=project AND r.session_id=session AND r.created_at<=COALESCE(
      CASE WHEN summing THEN GREATEST(
        (SELECT max(m.started_at) FROM session_message_processing m WHERE m.project_id=project AND m.session_id=session AND m.native_turn_id IS NOT NULL AND m.started_at<began
           AND NOT (m.state='failed' AND spent_summing_up(m.failure))),
        (SELECT max(t.created_at) FROM runtime_run t WHERE t.project_id=project AND t.session_id=session AND t.native_turn_id IS NOT NULL AND t.created_at<began
           AND NOT (t.state='failed' AND spent_summing_up(t.result_summary)))) END, began)
    UNION ALL SELECT 0,s.model FROM runtime_session s WHERE s.project_id=project AND s.session_id=session) x ORDER BY x.version DESC LIMIT 1 $$;

-- Gates that a spent quota closed: when that Turn began, whose quota it was, the model the Session's next Turn is asked with, and when it was last given a
-- model or an effort since; null when it was not.
CREATE VIEW spent_quota_gate AS
  SELECT g.project_id,g.session_id,t.began,t.summing,model_account(turn_model(g.project_id,g.session_id,t.began,t.summing)) AS account,
         turn_model(g.project_id,g.session_id,'infinity',false) AS model,
         (SELECT max(r.created_at) FROM session_execution_profile_revision r WHERE r.project_id=g.project_id AND r.session_id=g.session_id AND r.created_at>t.began) AS changed_at
    FROM session_recovery_gate g
    CROSS JOIN LATERAL (
      SELECT m.started_at AS began,spent_summing_up(m.failure) AS summing FROM session_message_processing m
        WHERE g.cause_kind='message' AND m.project_id=g.project_id AND m.message_id=g.cause_id AND m.session_id=g.session_id AND m.state='failed'
          AND m.failure_category='quota_exhausted' AND m.interrupt_operation_id IS NULL
      UNION ALL SELECT r.created_at,spent_summing_up(r.result_summary) FROM runtime_run r
        WHERE g.cause_kind='run' AND r.project_id=g.project_id AND r.run_id=g.cause_id AND r.session_id=g.session_id AND r.state='failed' AND r.failure_category='quota_exhausted') t
   WHERE g.phase='blocked';

-- Which Sessions a pause stops, or stopped: the one place that says so. It goes by the model the Session's next Turn is asked with, and for a pause that
-- is over by the one it had then. The next Turn needs the model before as well where the last one could not have it sum up, until somebody decides again.
CREATE VIEW session_provider_hold AS
  SELECT h.project_id,s.session_id,h.hold_id,h.provider,h.account,h.state,h.category,h.opened_at,h.released_at,h.release_summary
    FROM runtime_provider_hold h
    JOIN runtime_session s ON s.project_id=h.project_id AND s.runtime_provider=h.provider
   WHERE h.account IS NULL OR h.account=model_account(turn_model(s.project_id,s.session_id,COALESCE(h.released_at,'infinity'),false))
      OR EXISTS (SELECT 1 FROM spent_quota_gate g WHERE g.project_id=s.project_id AND g.session_id=s.session_id AND g.summing AND g.changed_at IS NULL
        AND g.account=h.account AND (h.released_at IS NULL OR h.released_at>=g.began));

-- As migration 214 left it, but for the pause: only one that stops this Session keeps its gate closed.
CREATE OR REPLACE VIEW child_loss_recoverable_gate AS
  SELECT g.project_id,g.session_id,g.version,g.cause_kind,g.cause_id,g.resume_message_id,g.blocked_since,
         a.attention_id,a.loss_reason,a.created_at AS lost_at
    FROM session_recovery_gate g
    JOIN runtime_session s ON s.project_id=g.project_id AND s.session_id=g.session_id AND s.state='ready'
    JOIN session_attention a ON a.project_id=g.project_id AND a.event_id=g.cause_id AND a.session_id=g.session_id
                            AND a.cause='connection_unavailable' AND a.task_id IS NULL
   WHERE g.phase='blocked' AND g.queue_id IS NULL AND g.claim_id IS NULL AND g.blocked_since IS NOT NULL
     AND a.loss_reason IN ('process_exited','stdout_closed','stdin_error','line_limit')
     AND (
       (g.cause_kind='message' AND g.cause_state='failed' AND EXISTS (SELECT 1 FROM session_message_processing p
          WHERE p.project_id=g.project_id AND p.message_id=g.cause_id AND p.session_id=g.session_id AND p.state='failed'
            -- The very attempt the child was lost under: a message sent again later (after a service without room) keeps its id and this record.
            AND p.started_at <= a.created_at
            AND p.native_turn_id IS NOT NULL AND p.failure_category IS NULL AND p.interrupt_operation_id IS NULL
            AND (p.failure='Native Turn interrupted' OR p.failure LIKE '原生一侧已中断，没有完成时间%')))
       OR (g.cause_kind='run' AND g.cause_state='interrupted' AND EXISTS (SELECT 1 FROM runtime_run r
          WHERE r.project_id=g.project_id AND r.run_id=g.cause_id AND r.session_id=g.session_id AND r.state='interrupted'
            AND r.native_turn_id IS NOT NULL AND NOT r.interrupt_requested AND r.stop_requested_at IS NULL AND r.failure_category IS NULL
            AND EXISTS (SELECT 1 FROM runtime_record_event e WHERE e.project_id=r.project_id AND e.run_id=r.run_id AND e.kind='run.dispatching'
              AND e.created_at <= a.created_at)))
     )
     AND NOT EXISTS (SELECT 1 FROM session_execution_profile e WHERE e.project_id=g.project_id AND e.session_id=g.session_id
                     AND e.activation_state<>'active')
     AND NOT EXISTS (SELECT 1 FROM session_provider_hold h WHERE h.project_id=g.project_id AND h.session_id=g.session_id AND h.state='held')
     AND NOT EXISTS (SELECT 1 FROM session_recovery_decision d WHERE d.project_id=g.project_id AND d.session_id=g.session_id
                     AND d.actor_id='system:runtime-recovery' AND d.created_at > g.blocked_since - interval '30 minutes');
