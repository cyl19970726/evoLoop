import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/161_flow_engine.sql", import.meta.url), "utf8")); };
export const down = false;
