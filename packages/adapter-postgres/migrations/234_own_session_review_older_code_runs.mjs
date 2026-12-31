import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/234_own_session_review_older_code_runs.sql", import.meta.url), "utf8")); };
export const down = false;
