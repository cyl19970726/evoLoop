import { readFileSync } from "node:fs";
export const up = pgm => { pgm.sql(readFileSync(new URL("../schema/214_child_loss_gate_recovery.sql", import.meta.url), "utf8")); };
export const down = false;
