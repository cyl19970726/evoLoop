import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/211_session_quota_alert.sql", import.meta.url), "utf8")); };
export const down = false;
