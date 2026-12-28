import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/232_quota_pause_by_account.sql", import.meta.url), "utf8")); };
export const down = false;
