#!/usr/bin/env node
// One step to move this branch's new migration to a free number, after check:migrations or check:open-pr-migrations says the number is taken.
//   node scripts/renumber-migration.mjs [--from NNN] [--to NNN] [--base origin/main] [--repo OWNER/NAME] [--pr NUMBER] [--offline] [--dry-run]
// Default: every migration this branch adds moves to the next numbers past the base branch AND past every number another open PR holds.
// The new number is always above the base maximum: a database already migrated to the base cannot run a smaller number later.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { applyRenumber, assertBaseFresh, numbersHeldByOtherPrs, ownMigrationFiles, planRenumber, proseMentions, touchedFiles } from "./lib/renumber-migration.mjs";
import { readOpenPrState } from "./check-open-pr-migrations.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const { values } = parseArgs({ options: { from: { type: "string", multiple: true }, to: { type: "string" }, base: { type: "string", default: "origin/main" },
  repo: { type: "string" }, pr: { type: "string" }, offline: { type: "boolean", default: false }, "dry-run": { type: "boolean", default: false } } });
try {
  let otherPrNumbers = [], mainFiles = [];
  let state = null;
  if (values.offline) console.log(`--offline：没法确认本地 ${values.base} 是最新的，也看不到别的开放 PR；请自己先 git fetch。`);
  else {
    assertBaseFresh(root, values.base);
    state = readOpenPrState({ repo: values.repo ?? process.env.GITHUB_REPOSITORY, base: values.base });
    mainFiles = state.mainFiles;
  }
  const { own, onBase } = ownMigrationFiles(root, values.base, undefined, mainFiles);
  if (state) {
    let mine = values.pr === undefined ? null : Number(values.pr);
    if (mine === null) {
      // The branch's own PR, if it has one, must not count as "another" PR holding the number.
      try { mine = JSON.parse(execFileSync("gh", ["pr", "view", "--json", "number"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })).number; }
      catch { /* no PR for this branch yet */ }
    }
    otherPrNumbers = numbersHeldByOtherPrs(state.prs, state.mainFiles, mine);
  }
  const plan = planRenumber({ own, onBase: [...onBase, ...mainFiles], otherPrNumbers, from: values.from ?? [], to: values.to ?? null });
  const dry = values["dry-run"];
  for (const move of plan.moves) console.log(`${dry ? "[dry-run] " : ""}${move.from} -> ${move.to}`);
  if (!dry) {
    const touched = touchedFiles(root, values.base);
    const changed = applyRenumber(root, plan, { touched });
    for (const file of changed) console.log(`updated references in ${file}`);
    const prose = proseMentions(root, plan, [...touched, ...changed]);
    if (prose.length) console.log(`These lines still name the old number in prose; check them by hand:\n${prose.map(item => `  - ${item}`).join("\n")}`);
    console.log("Done. Run `npm run check:migrations`, then commit and push.");
  }
} catch (error) { console.error(`renumber-migration: ${String(error.message).split("\n")[0]}`); process.exit(2); }
