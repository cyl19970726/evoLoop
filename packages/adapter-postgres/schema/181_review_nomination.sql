-- Only a trusted, scoped nomination is posted through this table. Ordinary
-- messages, including historical receipts, retain their original row shape.
CREATE TABLE session_message_review_nomination (
  project_id uuid NOT NULL,
  message_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  nominator_class text NOT NULL CHECK (nominator_class IN ('leader', 'requirements')),
  sender_actor_id text NOT NULL,
  session_id uuid NOT NULL,
  context_task_id uuid NOT NULL,
  context_task_revision_id uuid NOT NULL,
  content text NOT NULL CHECK (content ~ '^要求架构审核 [a-z0-9_.-]+/[a-z0-9_.-]+#[1-9][0-9]*$'),
  reply_to_message_id uuid,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, message_id),
  UNIQUE (project_id, operation_id),
  FOREIGN KEY (project_id, message_id) REFERENCES session_message(project_id, message_id)
);

CREATE FUNCTION post_review_nomination() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Always create a fresh, local, owned message. Its existing unique keys
  -- reject attempts to attach a credential to any previous message or operation.
  INSERT INTO session_message(project_id,message_id,operation_id,target_kind,session_id,
      sender_actor_id,content,context_task_id,context_task_revision_id,reply_to_message_id,
      state,version,created_at,updated_at)
    VALUES (NEW.project_id,NEW.message_id,NEW.operation_id,'owned',NEW.session_id,
      NEW.sender_actor_id,NEW.content,NEW.context_task_id,NEW.context_task_revision_id,NEW.reply_to_message_id,
      'queued',1,NEW.created_at,NEW.created_at)
    RETURNING project_id,message_id,operation_id INTO STRICT NEW.project_id,NEW.message_id,NEW.operation_id;
  RETURN NEW;
END $$;
CREATE TRIGGER review_nomination_at_post BEFORE INSERT ON session_message_review_nomination
  FOR EACH ROW EXECUTE FUNCTION post_review_nomination();
CREATE TRIGGER review_nomination_immutable BEFORE UPDATE OR DELETE ON session_message_review_nomination
  FOR EACH ROW EXECUTE FUNCTION deny_immutable_change();
