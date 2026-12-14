import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/148_acceptance_message_source.sql", import.meta.url), "utf8")); };
export const down = false;
