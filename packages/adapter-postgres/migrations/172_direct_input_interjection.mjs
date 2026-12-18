import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/172_direct_input_interjection.sql", import.meta.url), "utf8")); };
export const down = false;
