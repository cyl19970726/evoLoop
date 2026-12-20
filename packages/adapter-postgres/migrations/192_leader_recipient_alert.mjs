import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/192_leader_recipient_alert.sql", import.meta.url), "utf8")); };
export const down = false;
