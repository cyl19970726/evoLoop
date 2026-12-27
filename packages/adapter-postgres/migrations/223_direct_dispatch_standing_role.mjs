import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/223_direct_dispatch_standing_role.sql", import.meta.url), "utf8")); };
export const down = false;
