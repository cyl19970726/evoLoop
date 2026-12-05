import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/121_task_acceptance_purpose.sql", import.meta.url), "utf8")); };
export const down = false;
