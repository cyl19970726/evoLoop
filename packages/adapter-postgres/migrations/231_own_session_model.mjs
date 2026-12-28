import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/231_own_session_model.sql", import.meta.url), "utf8")); };
export const down = false;
