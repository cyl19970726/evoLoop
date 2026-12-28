/**
 * SQL: a pause that is open stops the Session of the row `s`. Which Sessions one stops is said in the database, by the view `session_provider_hold`
 * (migration 232): a spent quota those whose next Turn needs that account, a rejected login every one of the engine.
 */
export const sessionHeldSql = (s: string): string =>
  `EXISTS(SELECT 1 FROM session_provider_hold sh WHERE sh.project_id=${s}.project_id AND sh.session_id=${s}.session_id AND sh.state='held')`;
