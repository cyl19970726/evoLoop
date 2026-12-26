#!/usr/bin/env node
// The canvas as evoLoop's agents call it. The program is apps/canvas and knows nothing of evoLoop; everything given here goes on to it unchanged. Two things
// are evoLoop's own: the names it has for this machine's Chrome, and `pack`, which makes a Document out of a canvas.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PACK_HELP, packCommand } from "./pack.mjs";

const program = new URL("../../../apps/canvas/bin/canvas.mjs", import.meta.url), { argv, env } = process, [name] = argv.slice(2);
for (const [its, ours] of [["CANVAS_CHROME", env.EVOLOOP_CHROME], ["CHROME_PATH", env.SEAT_BROWSER_CHROME], ["CANVAS_NO_SANDBOX", env.EVOLOOP_CANVAS_NO_SANDBOX || env.SEAT_BROWSER_NO_SANDBOX]]) if (!env[its] && ours) env[its] = ours;

if (!existsSync(program)) {
  process.stderr.write(`画布的程序不在 ${fileURLToPath(program)}。这个技能要在 evoLoop 的仓库里用，仓库要有 apps/canvas\n`);
  process.exitCode = 2;
} else if (name === "pack") process.exitCode = await packCommand(argv.slice(3));
else {
  await import(program.href);
  if (!name || name === "help" || argv.includes("--help")) process.stdout.write(PACK_HELP);
}
