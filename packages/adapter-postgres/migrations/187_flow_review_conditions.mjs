import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/187_flow_review_conditions.sql", import.meta.url), "utf8")); };
export const down = false;
