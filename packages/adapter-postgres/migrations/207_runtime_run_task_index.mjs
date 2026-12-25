import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/207_runtime_run_task_index.sql", import.meta.url), "utf8")); };
export const down = false;
