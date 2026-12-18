-- Flow YAML round 2, gap 4. A Task that names its consumer (named_agent, business_session or no target) is pinned to the
-- Flow that claims its kind when that consumer is a member of the Flow's first check step. The Flow then rewrites the
-- acceptance to named_agent with the seat it picks (the named consumer first). What the creator wrote stays here, on
-- the proposal that carries the pin: {"consumer": "...", "acceptanceTarget": "business_session" | "named_agent" | null}.
ALTER TABLE task_proposal ADD COLUMN flow_adopted_from jsonb
  CHECK (flow_adopted_from IS NULL OR (flow_name IS NOT NULL AND jsonb_typeof(flow_adopted_from)='object'
    AND jsonb_typeof(flow_adopted_from->'consumer')='string'
    AND COALESCE(flow_adopted_from->>'acceptanceTarget','') IN ('','named_agent','business_session')));
-- A revision that drops a pin (task.update named another consumer or target) says which Flow revision it left:
-- {"flowName": "...", "flowVersion": n}. Only on that one proposal; later revisions do not carry it.
ALTER TABLE task_proposal ADD COLUMN flow_released_from jsonb
  CHECK (flow_released_from IS NULL OR (flow_name IS NULL AND jsonb_typeof(flow_released_from->'flowName')='string'
    AND jsonb_typeof(flow_released_from->'flowVersion')='number'));
