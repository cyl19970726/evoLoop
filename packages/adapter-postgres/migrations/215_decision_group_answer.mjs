import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/215_decision_group_answer.sql", import.meta.url), "utf8")); };
export const down = false;
