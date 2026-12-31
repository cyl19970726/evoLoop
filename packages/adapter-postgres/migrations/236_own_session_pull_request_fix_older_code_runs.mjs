import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/236_own_session_pull_request_fix_older_code_runs.sql", import.meta.url), "utf8")); };
export const down = false;
