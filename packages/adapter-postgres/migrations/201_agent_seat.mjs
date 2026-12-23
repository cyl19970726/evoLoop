import { readFileSync } from "node:fs";

export async function up(pgm) {
  pgm.sql(readFileSync(new URL("../schema/201_agent_seat.sql", import.meta.url), "utf8"));
}

export const down = false;
