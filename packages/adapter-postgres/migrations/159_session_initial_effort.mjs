import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/159_session_initial_effort.sql", import.meta.url), "utf8")); };
export const down = false;
