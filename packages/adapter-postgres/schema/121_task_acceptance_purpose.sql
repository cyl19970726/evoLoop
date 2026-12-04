-- Purpose is a declaration on a fixed proposal. Existing rows retain an unknown purpose.
ALTER TABLE task_proposal ADD COLUMN acceptance_purpose text;
ALTER TABLE task_proposal ADD CONSTRAINT task_proposal_acceptance_purpose_check
  CHECK (acceptance_purpose IS NULL OR (
    acceptance_mode IS NOT DISTINCT FROM 'human_required'
    AND acceptance_purpose IN ('opinion', 'acceptance')
  ));
