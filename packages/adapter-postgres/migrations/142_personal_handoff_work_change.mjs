import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/142_personal_handoff_work_change.sql", import.meta.url), "utf8")); };
export const down = false;
