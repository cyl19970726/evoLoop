import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/140_message_group.sql", import.meta.url), "utf8")); };
export const down = false;
