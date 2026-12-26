#!/usr/bin/env node
// Can one built release read what another one runs on? Asked before the service is switched back: a version refuses the whole private configuration, or the
// whole identity file, for one section it does not know, and then does not start. It is asked with the versions' own code, each in a process of its own.
//   node scripts/release/can-read.mjs --older SOURCE --newer SOURCE [--integrations FILE] [--identities FILE]
//   env: EVOLOOP_DATABASE_URL for the team files; EVOLOOP_MACHINE_DIR as the service has it, or the directories this machine allows are not looked at
// The last line it prints is JSON, one entry for each of the three:
//   said      "read", "unread" or "not looked at", which is not "read"
//   starts    with "unread": whether the older version would start all the same, without those sections
//   sections  which ones, by their outermost name alone: a name further in can be that of a group or a person. Never what stands in them, nor the words
//             of an error, which can quote it.
//   both      what the newer version cannot read either, so that going back changes nothing about it
//   roots     that the directories this machine allows were not looked at. A service that belongs to no Hub has none
//   compared  false: the newer version gave no answer, so what the older one goes without may have been missing all along
// It reads only, and writes no copy of anything.
import { execFile } from "node:child_process";
import { createRequire, syncBuiltinESMExports } from "node:module";
import files from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const NOT_JSON = "it is not valid JSON", ANSWER = "can-read answer: ", WAIT_MS = 60_000;
const unique = names => [...new Set(names)];

// ---- One version, asked in a process of its own (--ask SOURCE). What it answers goes to the process that asked, through a pipe, and is not printed. --------

const part = (source, path) => import(pathToFileURL(join(source, path)));
const coded = code => Object.assign(new Error(), { code });
const json = async path => { const text = await files.readFile(path, "utf8"); try { return { text, value: JSON.parse(text) }; } catch { return { notJson: true }; } };

/** `without`: the sections it goes without. `refused`: it refuses the whole file, for the sections in `left`; `without` is then what it closes in the rest. */
async function configurationOf(source, path) {
  const { value, notJson } = await json(path); if (notJson) return { notJson };
  const { loadIntegrations } = await part(source, "apps/coordinator/dist/configuration.js"); if (typeof loadIntegrations !== "function") throw coded("loadIntegrations is not there");
  // It takes the name of a file. What is tried here stands under names that are no files, so that no part of the configuration is written anywhere.
  const tried = new Map(), { readFile } = files; let count = 0;
  files.readFile = async (name, ...rest) => tried.get(name) ?? readFile(name, ...rest); syncBuiltinESMExports();
  const takes = async part => {
    const name = `${source} can-read ${count += 1}`; tried.set(name, JSON.stringify(part));
    try {
      // With nothing beside the name, as the service does at its start.
      const loaded = await loadIntegrations(name);
      // Versions without `problems` say it beside the section, as `groupHarnessError`.
      return unique([...(loaded.problems ?? []).map(problem => problem.section), ...Object.keys(loaded).filter(key => key.endsWith("Error") && loaded[key]).map(key => key.slice(0, -"Error".length))]);
    } catch { return null; } finally { tried.delete(name); }
  };
  // A version that takes nothing from here is not one that refuses this file: it would be blamed on every section.
  if (!await takes({})) throw coded("it does not take an empty configuration either");
  const without = await takes(value); if (without) return { without };
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { refused: true, left: [], without: [] };
  // One that needs another may stand before it, so what was left out is tried again.
  const kept = {}; let left = Object.keys(value);
  for (let before = -1; left.length && left.length !== before;) {
    const again = []; before = left.length;
    for (const key of left) if (await takes({ ...kept, [key]: value[key] })) kept[key] = value[key]; else again.push(key);
    left = again;
  }
  return { refused: true, left, without: await takes(kept) ?? [] };
}

/** `refused`: the entries it is refused for, by number. */
async function identitiesOf(source, path) {
  const { text, value, notJson } = await json(path); if (notJson) return { notJson };
  const auth = await part(source, "apps/coordinator/dist/auth.js");
  if (!auth.readIdentities && !(auth.authConfigSchema && auth.parseAuthConfig)) throw coded("readIdentities is not there");
  try { if (auth.readIdentities) auth.readIdentities(text); else auth.authConfigSchema.parse(auth.parseAuthConfig(value)); return {}; } catch {
    // The error it throws has only words, and they quote. The schema says where.
    const issues = auth.authConfigSchema?.safeParse?.(value).error?.issues ?? [];
    return { refused: unique(issues.map(({ path }) => path[0]).filter(Number.isInteger)).map(at => at + 1) };
  }
}

/** Every version of the team file of every project that it cannot read: the seats read them all, and what was written once stays in the history. */
async function teamsOf(source, url) {
  const { teamSchema } = await part(source, "packages/contracts/dist/team-spec.js"); if (!teamSchema) throw coded("teamSchema is not there");
  const { Client } = createRequire(join(source, "packages/adapter-postgres/package.json"))("pg"), client = new Client({ connectionString: url, connectionTimeoutMillis: 5000, query_timeout: 15_000 });
  client.on("error", () => undefined); let rows;
  try {
    await client.connect(); await client.query("BEGIN READ ONLY");
    ({ rows } = await client.query("SELECT project_id, version, spec, version = max(version) OVER (PARTITION BY project_id) AS current FROM team_revision ORDER BY project_id, version"));
  } finally { await client.end().catch(() => undefined); }
  // A project whose team was taken away has none in its newest version.
  return { unread: rows.flatMap(({ project_id, version, spec, current }) => {
    const parsed = spec === null ? { success: true } : teamSchema.safeParse(spec); if (parsed.success) return [];
    return [{ row: `${project_id} ${version}`, current, sections: unique(parsed.error.issues.flatMap(({ path, code, keys }) => path.length ? [String(path[0])] : code === "unrecognized_keys" ? keys : [])) }];
  }) };
}

async function answer({ ask: source, integrations, identities }) {
  for (const [what, given, look] of [["configuration", integrations, configurationOf], ["identities", identities, identitiesOf], ["teams", process.env.EVOLOOP_DATABASE_URL, teamsOf]]) {
    if (!given) continue;
    // The code of an error and not its words: they can hold a path, an address or a part of the file. Each is written as soon as it is known.
    const found = await look(source, given).catch(error => ({ failed: String(error.code ?? error.name) }));
    // On a line of its own, whatever the version printed before it, and all of it: a pipe takes a long one in parts.
    await new Promise(done => process.stdout.write(`\n${ANSWER}${JSON.stringify({ what, ...found })}\n`, done));
  }
}

// ---- Both versions, compared -----------------------------------------------------------------------------------------------------------------------------

/** What a version answered before it ended, however it ended. Its own words on the error output go nowhere: they can quote the file. */
const asked = (source, args) => new Promise(done => {
  const child = execFile(process.execPath, [fileURLToPath(import.meta.url), "--ask", source, ...args], { timeout: WAIT_MS, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
    const ended = error ? error.killed ? `no answer within ${WAIT_MS / 1000} s` : `its code ended with ${error.code ?? error.signal}` : "its code ended without an answer", found = {};
    // One that was cut off is no answer, and takes nothing of the others with it.
    for (const line of stdout.split("\n")) if (line.startsWith(ANSWER)) try { const { what, ...rest } = JSON.parse(line.slice(ANSWER.length)); found[what] = rest; } catch { /* `ended` says how it ended */ }
    done(what => found[what] ?? { failed: ended });
  });
  child.stdin?.end();
});
const notLookedAt = why => ({ said: "not looked at", why });
/** What is said of `runtime.grants` is `runtime`. The two versions are compared by the whole name. */
const outer = names => unique(names.map(name => name.split(".")[0]));
const read = both => ({ said: "read", ...(both.length ? { both } : {}) });
const comparedTo = newer => newer.failed ? { compared: false } : {};

function configuration(older, newer) {
  if (older.failed) return notLookedAt(older.failed);
  if (older.notJson) return { said: "unread", starts: false, sections: [], why: NOT_JSON };
  // Where the newer one refuses the whole file now, the one that runs read it when it was right: nothing is taken off.
  const same = newer.refused ? [] : newer.without ?? [], beyond = older.without.filter(section => !same.includes(section));
  // The keys of the file are its outermost names as they stand, also one with a point in it.
  if (older.refused) return { said: "unread", starts: false, sections: unique([...older.left, ...outer(beyond)]) };
  return beyond.length ? { said: "unread", starts: true, sections: outer(beyond), ...comparedTo(newer) } : read(outer(older.without));
}
const identities = older => older.failed ? notLookedAt(older.failed) : older.notJson ? { said: "unread", starts: false, sections: [], why: NOT_JSON }
  : older.refused ? { said: "unread", starts: false, sections: older.refused.map(at => `entry ${at}`) } : read([]);
function teams(older, newer) {
  if (older.failed) return notLookedAt(older.failed);
  const same = new Set((newer.unread ?? []).map(({ row }) => row)), beyond = older.unread.filter(({ row }) => !same.has(row)), names = rows => unique(rows.flatMap(({ sections }) => sections));
  return beyond.length ? { said: "unread", starts: true, sections: names(beyond), why: beyond.some(({ current }) => current) ? "in the version in use" : "in the history", ...comparedTo(newer) } : read(names(older.unread));
}

const { values } = parseArgs({ options: { older: { type: "string" }, newer: { type: "string" }, ask: { type: "string" }, integrations: { type: "string" }, identities: { type: "string" } } });
if (values.ask) { await answer(values); process.exit(0); }
if (!values.older || !values.newer) { console.error("usage: can-read.mjs --older SOURCE --newer SOURCE [--integrations FILE] [--identities FILE]"); process.exit(2); }
const given = values.integrations ? ["--integrations", values.integrations] : [];
// The newer one is not asked for the identity file: it runs with it, and a version takes the whole of it or nothing.
const [older, newer] = await Promise.all([asked(values.older, [...given, ...(values.identities ? ["--identities", values.identities] : [])]), asked(values.newer, given)]);
console.log(JSON.stringify([
  { what: "configuration", ...(values.integrations ? configuration(older("configuration"), newer("configuration")) : notLookedAt("config.backup.integrations is not set")),
    ...(process.env.EVOLOOP_MACHINE_DIR?.trim() ? {} : { roots: "not looked at: EVOLOOP_MACHINE_DIR is not set" }) },
  { what: "identities", ...(values.identities ? identities(older("identities")) : notLookedAt("config.identityFile is not set")) },
  { what: "teams", ...(process.env.EVOLOOP_DATABASE_URL ? teams(older("teams"), newer("teams")) : notLookedAt("EVOLOOP_DATABASE_URL is not set")) },
]));
