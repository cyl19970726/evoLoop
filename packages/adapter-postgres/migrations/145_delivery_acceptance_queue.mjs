import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/145_delivery_acceptance_queue.sql", import.meta.url), "utf8")); };
export const down = false;
