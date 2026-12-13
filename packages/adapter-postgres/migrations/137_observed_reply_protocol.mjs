import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/137_observed_reply_protocol.sql", import.meta.url), "utf8")); };
export const down = false;
