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

-- Which Sessions a pause stops, or stopped: the one place that says so. It goes by the model the Session's next Turn is asked with, and for a pause that
-- is over by the one it had then.
CREATE VIEW session_provider_hold AS
  SELECT h.project_id,s.session_id,h.hold_id,h.provider,h.account,h.state,h.category,h.opened_at,h.released_at,h.release_summary
    FROM runtime_provider_hold h
    JOIN runtime_session s ON s.project_id=h.project_id AND s.runtime_provider=h.provider
   WHERE h.account IS NULL OR h.account=model_account(COALESCE((SELECT r.model FROM session_execution_profile_revision r
      WHERE r.project_id=s.project_id AND r.session_id=s.session_id AND (h.released_at IS NULL OR r.created_at<=h.released_at)
      ORDER BY r.version DESC LIMIT 1),s.model));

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
