import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/130_project_member_name.sql", import.meta.url), "utf8")); };
export const down = false;
