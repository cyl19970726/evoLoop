-- A direct schedule goes back to the Leader when what its Role goes by has changed since it was approved, not when a revision was only
-- written down: one that waits to be accepted (candidate or deferred) changes nothing, as in `standingRevisionSql`
-- (packages/adapter-postgres/src/roles.ts), and binding a Session or continuing a trial leaves the text as it was. What is compared is the
-- text, not the revision. A schedule that went back before stays there. The rest of the function is as migration 108 wrote it.
CREATE OR REPLACE FUNCTION schedule_direct_intent(p_project uuid,p_schedule uuid,p_planned timestamptz,p_now timestamptz) RETURNS text LANGUAGE plpgsql AS $$
DECLARE pol schedule_dispatch_policy%ROWTYPE; cur schedule_revision%ROWTYPE; base schedule_revision%ROWTYPE; role_rev uuid; tz text; used integer;
  thash text; owner_role uuid; newest uuid; standing role_revision%ROWTYPE; role_same boolean;
BEGIN
  SELECT * INTO pol FROM schedule_dispatch_policy WHERE project_id=p_project AND schedule_id=p_schedule FOR UPDATE;
  IF NOT FOUND OR pol.mode<>'direct' THEN RETURN 'leader'; END IF;
  SELECT r.* INTO cur FROM schedule_revision r JOIN schedule_definition d ON d.project_id=r.project_id AND d.schedule_id=r.schedule_id AND d.current_revision_id=r.revision_id
    WHERE r.project_id=p_project AND r.schedule_id=p_schedule;
  thash := md5(cur.task_template::text);
  SELECT * INTO base FROM schedule_revision WHERE project_id=p_project AND schedule_id=p_schedule AND revision_id=pol.set_revision_id;
  owner_role := NULLIF(cur.task_template->>'owner','')::uuid;
  SELECT current_revision_id INTO newest FROM role_definition WHERE project_id=p_project AND role_id=owner_role;
  SELECT standing_rev.* INTO standing FROM role_definition role JOIN role_revision standing_rev ON standing_rev.project_id=role.project_id AND standing_rev.role_id=role.role_id
    WHERE role.project_id=p_project AND role.role_id=owner_role
      AND (role.state IN ('trial','active') AND standing_rev.revision_id=role.current_revision_id
        OR role.state IN ('candidate','deferred') AND standing_rev.state IN ('trial','active'))
    ORDER BY standing_rev.version DESC LIMIT 1;
  role_rev := COALESCE(standing.revision_id,newest);
  -- Nothing was written since the approval, or what the Role goes by reads as it did then. An approval that names a revision that waited
  -- (an older version wrote the newest one down) was not for what the Role went by, and a Role that goes by nothing has no such text:
  -- both have only the first.
  role_same := pol.role_revision_id IS NOT DISTINCT FROM newest OR standing.revision_id IS NOT NULL AND EXISTS (SELECT 1 FROM role_revision approved
    WHERE approved.project_id=p_project AND approved.role_id=owner_role AND approved.revision_id=pol.role_revision_id AND approved.state IN ('trial','active')
      AND approved.proposal=standing.proposal);
  IF pol.state<>'active' THEN
    INSERT INTO schedule_dispatch_log(project_id,schedule_id,planned_at_utc,state,reason,template_hash,role_revision_id,decided_at)
      VALUES(p_project,p_schedule,p_planned,'fell_back','POLICY_'||upper(pol.state),thash,role_rev,p_now) ON CONFLICT DO NOTHING;
    RETURN 'leader';
  END IF;
  IF base.task_template IS DISTINCT FROM cur.task_template OR NOT role_same THEN
    UPDATE schedule_dispatch_policy SET mode='leader',version=version+1,revert_reason=CASE WHEN base.task_template IS DISTINCT FROM cur.task_template
      THEN 'TEMPLATE_CHANGED' ELSE 'ROLE_BINDING_CHANGED' END,updated_at=p_now WHERE project_id=p_project AND schedule_id=p_schedule;
    INSERT INTO schedule_dispatch_log(project_id,schedule_id,planned_at_utc,state,reason,template_hash,role_revision_id,decided_at)
      VALUES(p_project,p_schedule,p_planned,'fell_back','RETURNED_TO_LEADER',thash,role_rev,p_now) ON CONFLICT DO NOTHING;
    RETURN 'leader';
  END IF;
  IF pol.daily_run_budget IS NOT NULL THEN
    tz := cur.timezone;
    SELECT count(*) INTO used FROM schedule_dispatch_log l WHERE l.project_id=p_project AND l.schedule_id=p_schedule AND l.state IN ('pending','dispatched')
      AND (l.planned_at_utc AT TIME ZONE tz)::date=(p_planned AT TIME ZONE tz)::date;
    IF used>=pol.daily_run_budget THEN
      INSERT INTO schedule_dispatch_log(project_id,schedule_id,planned_at_utc,state,reason,task_id,template_hash,role_revision_id,decided_at)
        VALUES(p_project,p_schedule,p_planned,'skipped','DAILY_BUDGET',
          (SELECT o.task_id FROM schedule_occurrence o WHERE o.project_id=p_project AND o.schedule_id=p_schedule AND o.state='created' ORDER BY o.planned_at_utc DESC LIMIT 1),
          thash,role_rev,p_now) ON CONFLICT DO NOTHING;
      RETURN 'skip';
    END IF;
  END IF;
  INSERT INTO schedule_dispatch_log(project_id,schedule_id,planned_at_utc,state,reason,template_hash,role_revision_id,execution_config,decided_at)
    VALUES(p_project,p_schedule,p_planned,'pending','',thash,role_rev,
      jsonb_build_object('roleRevisionId',role_rev,'templateRevisionId',cur.revision_id,'waitLimitMinutes',pol.wait_limit_minutes),p_now) ON CONFLICT DO NOTHING;
  PERFORM set_config('evoloop.direct_dispatch','on',true);
  UPDATE schedule_dispatch_policy SET consecutive_skips=0 WHERE project_id=p_project AND schedule_id=p_schedule AND consecutive_skips>0;
  RETURN 'direct';
END $$;
