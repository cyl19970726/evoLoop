import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/129_provider_hold_quota_reset.sql", import.meta.url), "utf8")); };
export const down = false;
