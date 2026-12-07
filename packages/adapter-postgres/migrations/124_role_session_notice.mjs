import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/124_role_session_notice.sql", import.meta.url), "utf8")); };
export const down = false;
