import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/125_decision_request_reader_brief.sql", import.meta.url), "utf8")); };
export const down = false;
