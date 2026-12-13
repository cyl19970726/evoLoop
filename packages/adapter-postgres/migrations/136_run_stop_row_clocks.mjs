import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/136_run_stop_row_clocks.sql", import.meta.url), "utf8")); };
export const down = false;
