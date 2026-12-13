-- A bound Turn can still be occupying its Session while its completion is being checked.
-- Record the wait on the message without changing the recovery gate or the processing state.
DO $migration$
DECLARE
  def text := pg_get_functiondef('protect_session_message_identity()'::regprocedure);
  anchor text := $sql$(NEW.state=OLD.state AND NEW.blocked_reason IS DISTINCT FROM OLD.blocked_reason AND OLD.state='queued')$sql$;
  wait_only text := $sql$(NEW.state=OLD.state AND OLD.state IN ('processing','unknown')
    AND NEW.blocked_reason IS DISTINCT FROM OLD.blocked_reason
    AND (to_jsonb(NEW) - ARRAY['blocked_reason','version','updated_at'])
      = (to_jsonb(OLD) - ARRAY['blocked_reason','version','updated_at']))$sql$;
BEGIN
  IF strpos(def,anchor)=0 THEN RAISE EXCEPTION 'message wait reason guard not found'; END IF;
  EXECUTE replace(def,anchor,anchor || ' OR ' || wait_only);
END $migration$;
