-- A Task may hand in several pieces (docs/architecture/contracts.md, 一件任务交几样). Additive only: every Task and Delivery that existed before
-- keeps NULL, which means one thing, as before. The kinds are the program's list (packages/contracts/src/task-parts.ts); here it is only a list.

-- What the Task asks for: kind, name, and why a piece is not wanted. Written with the acceptance, one row per Task revision.
ALTER TABLE task_proposal ADD COLUMN parts jsonb CHECK(parts IS NULL OR jsonb_typeof(parts)='array');
-- What was handed in beside the main piece, which stays in artifact_ref, artifact_revision and content_hash.
ALTER TABLE delivery ADD COLUMN parts jsonb CHECK(parts IS NULL OR jsonb_typeof(parts)='array');

-- As in 041, with one more thing compared: the pieces recorded are exactly the pieces signed. Neither has any on a Delivery of one thing.
CREATE OR REPLACE FUNCTION guard_ordinary_delivery_operation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s ordinary_run_submission%ROWTYPE;
BEGIN
  SELECT * INTO s FROM ordinary_run_submission
    WHERE project_id=NEW.project_id AND delivery_operation_id=NEW.operation_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Preserve a definite rejection of the signer's original Delivery command so
  -- the sealer can read and classify that operation instead of looping on unknown.
  IF NEW.command_type='delivery.record' AND NEW.actor_id=s.submitted_by
    AND NEW.command_hash=s.delivery_command_hash
    AND NEW.result->>'status'='rejected' AND s.state IN ('sealing','unknown') THEN
    RETURN NULL;
  END IF;
  IF NEW.command_type<>'delivery.record' OR NEW.actor_id<>s.submitted_by
    OR NEW.command_hash IS DISTINCT FROM s.delivery_command_hash
    OR NEW.result->>'status'<>'applied' OR NEW.result->>'entityId'<>s.task_id::text
    OR s.state NOT IN ('sealing','unknown') OR NOT EXISTS (
      SELECT 1 FROM delivery d WHERE d.project_id=s.project_id
        AND d.delivery_id=(NEW.result->>'revisionId')::uuid AND d.task_id=s.task_id
        AND d.run_id=s.run_id AND d.actor_id=s.submitted_by
        AND d.artifact_ref=s.delivery_intent->>'artifactRef'
        AND d.artifact_revision=s.delivery_intent->>'artifactRevision'
        AND d.content_hash=s.delivery_intent->>'contentHash'
        AND d.technical_result=s.delivery_intent->>'technicalResult'
        AND d.technical_evidence=s.delivery_intent->>'technicalEvidence'
        AND d.reason=s.delivery_intent->>'reason'
        AND d.parts IS NOT DISTINCT FROM s.delivery_intent->'parts') THEN
    RAISE EXCEPTION 'Delivery operation is reserved for a signed Run submission' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
