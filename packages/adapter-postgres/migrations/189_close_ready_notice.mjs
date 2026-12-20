import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/189_close_ready_notice.sql", import.meta.url), "utf8")); };
export const down = false;
