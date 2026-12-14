import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/144_direct_input_task_context.sql", import.meta.url), "utf8")); };
export const down = false;
