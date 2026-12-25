import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/209_own_session.sql", import.meta.url), "utf8")); };
export const down = false;
