-- Acceptance conditions that ask for the architecture reviewer's verdict (「架构席对新头具名复审通过」). Nobody but the
-- reviewer can answer them, yet the check seat was asked to judge every condition, so finished work was failed and sent
-- back only because the verdict had not arrived. In a Flow with an `accept: verdict` step, that step guarantees them:
--   * the proposal keeps their numbers (core reads them from the wording when the Task is registered or updated);
--   * a Task with such a condition needs the review step without a separate nomination, so leaving the condition to the
--     step never lets a Task close without the verdict it asks for;
--   * the check seat's message names the numbers it must not judge.
-- NULL on every row that exists, and on every Task outside a Flow: nothing changes for them.
ALTER TABLE task_proposal ADD COLUMN flow_review_conditions integer[]
  CHECK (flow_review_conditions IS NULL OR (flow_name IS NOT NULL AND cardinality(flow_review_conditions)>0));

-- The numbers in effect for a Task at one revision (NULL: its current one).
CREATE FUNCTION flow_review_conditions_of(p_project uuid, p_task uuid, p_revision uuid) RETURNS integer[] LANGUAGE sql STABLE AS $$
  SELECT p.flow_review_conditions FROM task_proposal p
  JOIN task_revision r ON r.project_id=p.project_id AND r.task_id=p.task_id AND r.revision_id=p.task_revision_id
  WHERE p.project_id=p_project AND p.task_id=p_task AND r.version<=(SELECT x.version FROM task_revision x WHERE x.project_id=p_project
    AND x.task_id=p_task AND x.revision_id=COALESCE(p_revision,(SELECT t.current_revision_id FROM task t WHERE t.project_id=p_project AND t.task_id=p_task)))
  ORDER BY r.version DESC LIMIT 1
$$;

-- As in 184, with the Task's own acceptance asking for the verdict as a third reason.
CREATE OR REPLACE FUNCTION flow_task_nominated(p_project uuid, p_task uuid, p_reviewers text[]) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM session_message_review_nomination n WHERE n.project_id=p_project AND n.context_task_id=p_task)
    OR EXISTS (SELECT 1 FROM flow_review_verdicts v WHERE v.project_id=p_project AND v.task_id=p_task AND v.reviewer=ANY(p_reviewers))
    OR flow_review_conditions_of(p_project, p_task, NULL) IS NOT NULL
$$;

-- The dispatch message. A review step is asked for its verdict, not for an acceptance: "请独立验收" made a real reviewer
-- refuse to sign, because accepting is another seat's duty.
CREATE OR REPLACE FUNCTION acceptance_dispatch_content(task_id uuid, delivery_id uuid, recipient text, verdict boolean)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE WHEN verdict THEN format('请审核任务 %s 的固定交付 %s 并给出结论。从任务的交付记录打开成果和改动，审完以 %s 在这份交付上记一条观察（observation.record）。' ||
    '这一步要给结论：记观察时带 verdict（pass 配 result used，changes 或 reject 配 failed，owner 配 notUsed），不带 verdict 会被拒。' ||
    '这条观察就是流转要的审核结论，不是替验收者签收；只写报告或回消息不算，任务关不了。', task_id, delivery_id, recipient)
  ELSE format('请独立验收任务 %s 的固定交付 %s。从任务的交付记录打开该成果，按固定修订的验收条件核对，再以 %s 在该交付上登记使用观察。',
    task_id, delivery_id, recipient) END
$$;
-- The full text of one check item, from facts that cannot change after the Delivery (the pinned Flow revision and the
-- proposal of the Delivery's own Task revision), so the receipt check always rebuilds what was sent.
CREATE FUNCTION flow_dispatch_content(p_project uuid, p_delivery uuid, p_check text, p_recipient text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT acceptance_dispatch_content(d.task_id, d.delivery_id, p_recipient, v.verdict) || CASE WHEN p_check<>'' AND NOT v.verdict AND n.numbers IS NOT NULL THEN
    format('验收条件第 %s 条要的架构结论由流转的审核步给，不由你判：这条其余部分都成立就记 passed，没有其余部分就记 notChecked；不要因为架构还没有结论判失败，也不要因此整体记 notUsed，别的条目都通过就整体记 used。',
      array_to_string(n.numbers,'、')) ELSE '' END
  FROM delivery d CROSS JOIN LATERAL (SELECT flow_check_accepts_verdict(p_project, p_delivery, p_check) AS verdict) v
  CROSS JOIN LATERAL (SELECT flow_review_conditions_of(p_project, d.task_id, d.task_revision_id) AS numbers) n
  WHERE d.project_id=p_project AND d.delivery_id=p_delivery
$$;
CREATE FUNCTION acceptance_direct_post_hash(sender text, project_id uuid, task_id uuid, revision_id uuid,
    session_id uuid, operation_id uuid, message_id uuid, content text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT encode(sha256(convert_to(format(
    '{"actorId":%s,"command":{"content":%s,"context":{"taskId":"%s","taskRevisionId":"%s"},"messageId":"%s","operationId":"%s","projectId":"%s","target":{"kind":"owned","sessionId":"%s"},"type":"session.message.post"}}',
    to_json(sender), to_json(content), task_id,revision_id,message_id,operation_id,project_id,session_id
  ),'UTF8')),'hex')
$$;
CREATE OR REPLACE VIEW automatic_acceptance_reservation_outcome AS
SELECT q.project_id,q.delivery_id,CASE
  WHEN q.state='reconciliation_required' THEN 'conflict'
  WHEN e.outcome='unwritten' AND j.operation_id IS NOT NULL AND (j.result->>'code'='OPERATION_REUSED' OR q.target IS DISTINCT FROM 'named_agent'
    OR j.command_hash IS DISTINCT FROM acceptance_direct_post_hash(q.sender,q.project_id,q.task_id,d.task_revision_id,
      q.session_id,q.message_operation_id,q.message_id,flow_dispatch_content(q.project_id,q.delivery_id,q.check_id,q.recipient))) THEN 'conflict'
  ELSE e.outcome END AS outcome, q.check_id
FROM delivery_acceptance_queue q
JOIN delivery d USING(project_id,delivery_id)
JOIN automatic_acceptance_write_evidence e ON e.project_id=q.project_id AND e.delivery_id=q.delivery_id AND e.check_id=q.check_id
LEFT JOIN operation_journal j ON j.project_id=q.project_id AND j.operation_id=q.message_operation_id;
