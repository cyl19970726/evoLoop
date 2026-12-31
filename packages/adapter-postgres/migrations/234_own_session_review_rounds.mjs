import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/234_own_session_review_rounds.sql", import.meta.url), "utf8")); };
export const down = false;
