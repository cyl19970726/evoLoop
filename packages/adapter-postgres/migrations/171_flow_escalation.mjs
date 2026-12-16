import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/171_flow_escalation.sql", import.meta.url), "utf8")); };
export const down = false;
