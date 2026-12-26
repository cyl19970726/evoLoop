#!/usr/bin/env node
// Can one built release read what another one runs on? Asked before the service is switched back: a version refuses the whole private configuration, or the
// whole identity file, for one section it does not know, and then does not start. It is asked with the versions' own code, each from its own directory.
//   node scripts/release/can-read.mjs --older SOURCE --newer SOURCE [--integrations FILE] [--identities FILE]     (EVOLOOP_DATABASE_URL for the team files)
// The last line it prints is JSON, one entry for each of the three:
//   said      "read", "unread" or "not looked at", which is not "read"
//   starts    with "unread": whether the older version would start all the same, without those sections
//   sections  which ones, by their outermost name alone: a name further in can be that of a group or a person. Never what stands in them, nor the words
//             of an error, which can quote it.
//   both      what the newer version cannot read either, so that going back changes nothing about it
// It reads only, and writes no copy of anything.
import { createRequire, syncBuiltinESMExports } from "node:module";
import files from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const part = (source, path) => import(pathToFileURL(join(source, path)));
const isObject = value => typeof value === "object" && value !== null && !Array.isArray(value);
const notLookedAt = why => ({ said: "not looked at", why });
/** What is said of `runtime.grants` is `runtime`. The two versions are compared by the whole name. */
const outer = names => [...new Set(names.map(name => name.split(".")[0]))];
const read = (both = []) => ({ said: "read", ...(both.length ? { both: outer(both) } : {}) });
const NOT_JSON = "it is not valid JSON";

// `loadIntegrations` takes the name of a file. What is tried here stands under names that are no files, so that no part of the configuration is written anywhere.
const tried = new Map(), readFile = files.readFile;
files.readFile = async (path, ...rest) => tried.get(path) ?? readFile(path, ...rest);
syncBuiltinESMExports();

/** How a version takes a configuration: null when it refuses it as a whole, or else the sections it goes without. */
async function configurationReader(source) {
  const { loadIntegrations } = await part(source, "apps/coordinator/dist/configuration.js"); let count = 0;
  if (typeof loadIntegrations !== "function") throw Object.assign(new Error(), { code: "loadIntegrations is not there" });
  return async value => {
    const name = `${source} can-read ${count += 1}`; tried.set(name, JSON.stringify(value));
    try {
      const loaded = await loadIntegrations(name, { allowedRoots: null });
      // Versions without `problems` say it beside the section, as `groupHarnessError`.
      const beside = Object.keys(loaded).filter(key => key.endsWith("Error") && loaded[key]).map(key => key.slice(0, -"Error".length));
      return [...new Set([...(loaded.problems ?? []).map(problem => problem.section), ...beside])];
    } catch { return null; } finally { tried.delete(name); }
  };
}

/** The sections without which it is not refused. One that needs another may stand before it, so what was left out is tried again. */
async function refusedFor(takes, value) {
  const kept = {}; let left = Object.keys(value);
  for (let before = -1; left.length && left.length !== before;) {
    const again = []; before = left.length;
    for (const key of left) if (await takes({ ...kept, [key]: value[key] })) kept[key] = value[key]; else again.push(key);
    left = again;
  }
  return { left, kept };
}

async function configuration(older, newer, path) {
  if (!path) return notLookedAt("config.backup.integrations is not set");
  const text = await readFile(path, "utf8"); let value; try { value = JSON.parse(text); } catch { return { said: "unread", starts: false, sections: [], why: NOT_JSON }; }
  const takes = await configurationReader(older);
  // A version that takes nothing from here is not one that refuses this file: it would be blamed on every section.
  if (!await takes({})) return notLookedAt("it does not take an empty configuration either");
  // The newer one may be too broken to be asked, which is when one wants to go back.
  const without = await takes(value), now = await configurationReader(newer).then(reader => reader(value)).catch(() => null) ?? [];
  const beyond = sections => sections.filter(section => !now.includes(section));
  if (without) return beyond(without).length ? { said: "unread", starts: true, sections: outer(beyond(without)) } : read(without);
  if (!isObject(value)) return { said: "unread", starts: false, sections: [] };
  const { left, kept } = await refusedFor(takes, value);
  // The keys of the file are its outermost names as they stand, also one with a point in it.
  return { said: "unread", starts: false, sections: [...new Set([...left, ...outer(beyond(await takes(kept) ?? []))])] };
}

async function identities(older, path) {
  if (!path) return notLookedAt("config.identityFile is not set");
  const text = await readFile(path, "utf8"); let value; try { value = JSON.parse(text); } catch { return { said: "unread", starts: false, sections: [], why: NOT_JSON }; }
  const auth = await part(older, "apps/coordinator/dist/auth.js");
  const reads = auth.readIdentities ?? (() => auth.authConfigSchema.parse(auth.parseAuthConfig(value)));
  if (!auth.readIdentities && !(auth.authConfigSchema && auth.parseAuthConfig)) return notLookedAt("readIdentities is not there");
  try { reads(text); return read(); } catch {
    // The error it throws has only words, and they quote. The schema says where: the outermost here is the entry, by its number.
    const issues = auth.authConfigSchema?.safeParse?.(value).error?.issues ?? [];
    return { said: "unread", starts: false, sections: [...new Set(issues.map(({ path }) => path[0]).filter(Number.isInteger))].map(at => `entry ${at + 1}`) };
  }
}

async function teams(older, newer, url) {
  if (!url) return notLookedAt("EVOLOOP_DATABASE_URL is not set");
  const schema = async source => (await part(source, "packages/contracts/dist/team-spec.js")).teamSchema, mine = await schema(older), theirs = await schema(newer).catch(() => null);
  if (!mine) return notLookedAt("teamSchema is not there");
  const { Client } = createRequire(join(older, "packages/adapter-postgres/package.json"))("pg"), client = new Client({ connectionString: url, connectionTimeoutMillis: 5000, query_timeout: 15_000 });
  client.on("error", () => undefined); let rows;
  try {
    await client.connect(); await client.query("BEGIN READ ONLY");
    // Every version of every project: the seats read them all, and what was written once stays in the history.
    ({ rows } = await client.query("SELECT spec, version = max(version) OVER (PARTITION BY project_id) AS current FROM team_revision ORDER BY project_id, version"));
  } finally { await client.end().catch(() => undefined); }
  const sections = issues => issues.flatMap(({ path, code, keys }) => path.length ? [String(path[0])] : code === "unrecognized_keys" ? keys : []);
  const unread = new Set(), both = new Set(); let current = false, any = false;
  for (const row of rows) {
    // A project whose team was taken away has none in its newest version.
    const said = row.spec === null ? { success: true } : mine.safeParse(row.spec); if (said.success) continue;
    if (theirs && !theirs.safeParse(row.spec).success) { for (const name of sections(said.error.issues)) both.add(name); continue; }
    any = true; current ||= row.current; for (const name of sections(said.error.issues)) unread.add(name);
  }
  return any ? { said: "unread", starts: true, sections: [...unread], why: current ? "in the version in use" : "in the history" } : read([...both]);
}

// What falls over here ends without a word: node would print the error, which can quote the file. Whoever wants to go back is not kept waiting either.
process.on("uncaughtException", () => process.exit(3)); setTimeout(() => process.exit(4), 60_000);

const { values } = parseArgs({ options: { older: { type: "string" }, newer: { type: "string" }, integrations: { type: "string" }, identities: { type: "string" } } });
if (!values.older || !values.newer) { console.error("usage: can-read.mjs --older SOURCE --newer SOURCE [--integrations FILE] [--identities FILE]"); process.exit(2); }
const said = [];
for (const [what, ask] of [["configuration", () => configuration(values.older, values.newer, values.integrations)], ["identities", () => identities(values.older, values.identities)],
  ["teams", () => teams(values.older, values.newer, process.env.EVOLOOP_DATABASE_URL)]]) {
  // The code of an error and not its words: they can hold a path, an address or a part of the file.
  said.push({ what, ...await ask().catch(error => notLookedAt(String(error.code ?? error.name))) });
}
process.stdout.write(`${JSON.stringify(said)}\n`, () => process.exit(0));
