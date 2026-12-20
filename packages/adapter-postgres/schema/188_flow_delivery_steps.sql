-- Where one Delivery of a pinned Task stands, step by step. Closing asked every required step of the Flow; the work index
-- only looked at the Task's single consumer, so a Delivery whose architecture verdict was still missing showed "only
-- closing is left, nothing to accept" and then refused to close. Both read this one function now.
-- One row per step that applies to the Delivery (a `when: nominated` step only once its Task is nominated):
--   passed   settled: the recipient's own latest observation is an independent agent use, or the verdict is 通过
--   waiting  nobody has answered yet, or (unchecked) the answer was notUsed with no condition failed, some only not checked,
--            and it sent nothing back: the same member still has to settle the same Delivery
--   failed   a plain check answered failed or notUsed
-- Whether an unchecked answer sent the work back is read from the rework entry it made, not from the rule that makes one, so
-- this function is right whichever way that rule goes.
--   changes / reject / owner   the latest verdict on this commit; owner waits for a person to decide
-- No row: the Task follows no Flow, or the Flow revision has no content.
CREATE FUNCTION flow_delivery_steps(p_project uuid, p_delivery uuid)
RETURNS TABLE(ord bigint, check_id text, required boolean, accepts_verdict boolean, state text, actor_id text, session_id uuid, observation_id uuid, unchecked boolean)
LANGUAGE sql STABLE STRICT AS $$
  WITH d AS (SELECT * FROM delivery WHERE project_id=p_project AND delivery_id=p_delivery),
  f AS (SELECT (flow_of_delivery(p_project, p_delivery)).*)
  SELECT s.ord, s.step->>'id', COALESCE((s.step->>'required')::boolean, true), v.is_verdict,
    CASE WHEN v.is_verdict THEN CASE r.verdict WHEN 'pass' THEN 'passed' ELSE COALESCE(r.verdict,'waiting') END
      WHEN o.observation_id IS NULL OR o.unchecked THEN 'waiting'
      WHEN o.result<>'used' THEN 'failed'
      WHEN o.observer_kind='agent' AND d.submitted_by_actor_id IS NOT NULL AND o.actor_id<>d.submitted_by_actor_id THEN 'passed'
      ELSE 'waiting' END,
    -- Who it waits for or who answered: the author of the verdict, else the member the item went to.
    COALESCE(CASE WHEN v.is_verdict THEN (SELECT x.actor_id FROM consumer_observation x WHERE x.project_id=p_project AND x.observation_id=r.observation_id) END, q.recipient),
    COALESCE(q.session_id, q.seat_session_id),
    CASE WHEN v.is_verdict THEN r.observation_id ELSE o.observation_id END,
    COALESCE(o.unchecked, false)
  FROM f CROSS JOIN d
  CROSS JOIN LATERAL jsonb_array_elements(f.spec->'checks') WITH ORDINALITY s(step, ord)
  CROSS JOIN LATERAL (SELECT (s.step->>'accept') IS NOT DISTINCT FROM 'verdict' AS is_verdict) v
  LEFT JOIN LATERAL (SELECT * FROM flow_review_state(p_project, d.task_id, d.artifact_revision,
      ARRAY(SELECT jsonb_array_elements_text(s.step->'to')), f.team_version, COALESCE(d.submitted_by_actor_id, d.actor_id))
    WHERE v.is_verdict OR s.step->>'when'='nominated') r ON true
  LEFT JOIN delivery_acceptance_queue q ON q.project_id=p_project AND q.delivery_id=p_delivery AND q.check_id=s.step->>'id'
  LEFT JOIN LATERAL (SELECT x.observation_id, x.result, x.observer_kind, x.actor_id,
      x.result='notUsed' AND COALESCE(jsonb_path_exists(x.condition_review, '$.results[*] ? (@.result=="notChecked")')
        AND NOT jsonb_path_exists(x.condition_review, '$.results[*] ? (@.result=="failed")'), false)
        AND NOT EXISTS (SELECT 1 FROM session_line_entry e WHERE e.project_id=p_project AND e.task_id=d.task_id
          AND e.rework_observation_id=x.observation_id) AS unchecked
    FROM consumer_observation x
    WHERE NOT v.is_verdict AND x.project_id=p_project AND x.delivery_id=p_delivery AND x.observer=q.recipient AND x.actor_id=q.recipient
    ORDER BY x.sequence DESC LIMIT 1) o ON true
  WHERE f.spec IS NOT NULL AND (s.step->>'when' IS DISTINCT FROM 'nominated' OR r.nominated)
$$;
