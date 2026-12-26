import { PASSING_WAITS } from "@evoloop/contracts/session-messages";

// A starting entry keeps its place until the confirmation and Run reservation are settled.
// Among queued entries, only the first position can start. Compare the ordinary message
// timestamp to that entry's append time; the entry goes first on a tie.
export function sessionDispatchHead(project: string, session: string): string {
  return `SELECT e.entry_id,e.state,e.appended_at FROM session_line_entry e
    WHERE e.project_id=${project} AND e.session_id=${session} AND e.state IN ('queued','starting')
    ORDER BY (e.state='starting') DESC,e.position,e.entry_id LIMIT 1`;
}

// Its interjection is being sent or not yet known: it must not also begin a Turn, and the line does not wait for it.
export const interjectionUnsettled = (message: string): string => `EXISTS(SELECT 1 FROM session_direct_input di WHERE di.project_id=${message}.project_id
        AND di.from_message_id=${message}.message_id AND di.state IN ('attempted','unknown'))`;

// A line confirmation has its own dispatch path, and an unconfirmed superseded message
// stays parked until its sender acts. Neither is an older ordinary message for the line. One that only waits for
// something that passes keeps its place: right after a release it still carries the reason it waited for.
export const dispatchableOrdinaryMessage = `m.target_kind='owned' AND m.state='queued'
  AND (m.blocked_reason IS NULL OR split_part(m.blocked_reason,':',1) IN (${PASSING_WAITS.map(code => `'${code}'`).join(",")}))
  AND (m.superseded_at IS NULL OR m.superseded_confirmed_at IS NOT NULL) AND NOT ${interjectionUnsettled("m")}
  AND NOT EXISTS (SELECT 1 FROM session_line_entry own
    WHERE own.project_id=m.project_id AND own.session_id=m.session_id AND own.message_id=m.message_id)`;
