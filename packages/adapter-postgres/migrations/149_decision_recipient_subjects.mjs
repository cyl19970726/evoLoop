import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/149_decision_recipient_subjects.sql", import.meta.url), "utf8")); };
export const down = false;
