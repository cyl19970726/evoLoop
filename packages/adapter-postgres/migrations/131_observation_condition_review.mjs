import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/131_observation_condition_review.sql", import.meta.url), "utf8")); };
export const down = false;
