import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/188_flow_delivery_steps.sql", import.meta.url), "utf8")); };
export const down = false;
