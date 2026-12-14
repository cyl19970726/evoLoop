import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/146_acceptance_queue_admission.sql", import.meta.url), "utf8")); };
export const down = false;
