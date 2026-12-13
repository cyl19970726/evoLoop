import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/128_session_message_wait_reason.sql", import.meta.url), "utf8")); };
export const down = false;
