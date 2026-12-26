// Which files `npm run test:integration` runs, which database each gets, and which of the databases one CI job of several takes.
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";

const requiredDatabase = new Map([
  ["document-payloads.test.ts", "evoloop_document_test"],
  ["document-routes.test.ts", "evoloop_document_test"],
  ["facade.test.ts", "evoloop_facade_test"],
  ["scheduling-retired.test.ts", "evoloop_facade_test"],
  ["references.test.ts", "evoloop_references_test"],
  ["runtime.test.ts", "evoloop_runtime_test"],
  ["runtime-abandon.test.ts", "evoloop_runtime_abandon_test"],
  ["runtime-handoff.test.ts", "evoloop_runtime_handoff_test"],
  ["worker-cli-http.test.ts", "evoloop_journey_eval_test"],
  ["work-status.test.ts", "evoloop_journey_eval_test"],
  ["planning-sources.test.ts", "evoloop_journey_eval_test"],
  ["schedule-managed-bridge.test.ts", "evoloop_schedule_bridge_test"],
  ["hub.test.ts", "evoloop_hub_test"],
  ["hub-machine.test.ts", "evoloop_hub_test"],
  ["hub-machine-conflict.test.ts", "evoloop_hub_test"],
  ["hub-respond-limit.test.ts", "evoloop_hub_test"],
  ["hub-workbench.test.ts", "evoloop_hub_test"],
  ["hub-workbench-browser.test.ts", "evoloop_hub_test"],
  ["hub-page-requests-browser.test.ts", "evoloop_hub_test"],
]);
// Older integration fixtures allow only letters/underscores in their dedicated
// database name; the caller's base may contain digits (for example, v1).
const generalDatabase = "evoloop_integration_test";
const shardLetters = "abcdefghijklmnopqrstuvwxyz";

/** `EVOLOOP_TEST_GROUP=1/2`: the first of two groups. Nothing asked: null, everything runs. Anything else that cannot be read fails. */
export function testGroup(text) {
  if (text === undefined || text === "") return null;
  const [, index, total] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(text) ?? [];
  if (!index || Number(index) > Number(total)) throw new Error(`EVOLOOP_TEST_GROUP must be <i>/<n> with 1 <= i <= n, not ${text}`);
  return { index: Number(index), total: Number(total) };
}

/**
 * Every file with its database, as groups that share one: those run one after another, because fixtures reset and inspect their own database.
 * A long serial group is the critical path, so large groups are spread over extra databases of at most `shardSize` files each. Only the
 * two bulk groups are split; named databases stay as configured. The largest group comes first.
 */
export async function integrationGroups(root, baseName, shardSize) {
  const discovered = [
    ...(await readdir(resolve(root, "packages/adapter-postgres/test"))).filter(name => name.endsWith(".test.ts")).sort()
      .map(name => ({ path: `packages/adapter-postgres/test/${name}`, database: baseName })),
    ...(await readdir(resolve(root, "tests/integration"))).filter(name => name.endsWith(".test.ts")).sort()
      .map(name => ({ path: `tests/integration/${name}`, database: requiredDatabase.get(name) ?? generalDatabase })),
  ];
  const bulkDatabases = new Set([baseName, generalDatabase]);
  const files = [];
  for (const database of new Set(discovered.map(file => file.database))) {
    const group = discovered.filter(file => file.database === database);
    const shards = bulkDatabases.has(database) ? Math.min(shardLetters.length, Math.ceil(group.length / shardSize)) : 1;
    group.forEach((file, index) => {
      const shard = index % shards;
      // Shard 0 keeps the original name so a single-shard run behaves exactly as before.
      files.push({ ...file, database: shard === 0 ? database : database.replace(/_test$/, `_shard_${shardLetters[shard]}_test`) });
    });
  }
  return [...Map.groupBy(files, file => file.database).values()].sort((a, b) => b.length - a.length);
}

/**
 * The databases one job of several takes: dealt in turn, a database whole. Each is in exactly one job, and each job computes the same deal.
 * There is no table of times to keep: dealt this way the two halves came within a tenth of each other, as near as dealing by recorded time.
 */
export function dealtTo(group, groups) {
  const mine = group ? groups.filter((_, index) => index % group.total === group.index - 1) : groups;
  if (!mine.length) throw new Error("No integration tests found");
  return mine;
}
