import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/153_decision_request_subjects.sql", import.meta.url), "utf8")); };
export const down = false;
