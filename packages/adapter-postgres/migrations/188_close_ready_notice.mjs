import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/188_close_ready_notice.sql", import.meta.url), "utf8")); };
export const down = false;
