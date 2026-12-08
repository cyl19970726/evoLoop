// Fails when two different migrations share a number in the checked-out tree. In a pull request CI checks out the merge of
// the PR into main, so this finds a number the PR took that main (or another merged PR) already holds.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { checkMigrationNumbers, describeConflicts, readMigrationEntries } from "./lib/migration-numbers.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
function readBaseEntries(base) {
  const listing = execFileSync("git", ["ls-tree", "-r", "--name-only", base, "--", "migrations", "schema"], {
    cwd: resolve(root, "packages/adapter-postgres"), encoding: "utf8",
  });
  return listing.trimEnd().split("\n").filter(Boolean).map(path => {
    const [dir, name] = path.split("/");
    return { dir, name };
  });
}

// Pull requests compare the merge tree to the base commit that produced it.
const base = process.env.MIGRATION_BASE_SHA;
const result = checkMigrationNumbers(readMigrationEntries(root), base ? readBaseEntries(base) : []);
if (!result.ok) {
  console.error(describeConflicts(result));
  process.exit(1);
}
console.log(`Migration numbers are unique. Next free number: ${result.next}.`);
