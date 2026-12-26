import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { loadConfig, repoRoot, rollback, run } from "./release.mjs";

const SCRIPT = join(repoRoot, "scripts/release/can-read.mjs"), SECRET = "value-nobody-may-see";
const put = async (path, text) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); };
const temp = async t => { const root = await mkdtemp(join(tmpdir(), "can-read-")); t.after(() => rm(root, { recursive: true, force: true })); return root; };

/**
 * A built release that knows these sections of the configuration, fields of an identity, sections of a team file and of the settings of a Role. As in the real one the whole
 * configuration is refused for a section it does not know; one that says "wrong" is closed, and the rest stands. `rows` and `settings` are what its database holds.
 */
async function built(dir, { config = ["alerts", "runtime"], needs = {}, identity = ["actorId", "token"], team = ["members"], rows = [], role = ["can", "runtime"], settings = [], lacks = [], old = false, roots = false } = {}) {
  await put(join(dir, "package.json"), '{"type":"module"}');
  const files = {
    "apps/coordinator/dist/configuration.js": `import { readFile } from "node:fs/promises";
      export async function loadIntegrations(path, options = {}) {
        // At a real start nothing is given, and the directories this machine allows are looked up.
        if (options.allowedRoots === undefined && process.env.EVOLOOP_MACHINE_DIR && ${JSON.stringify(roots)}) throw new Error("outside the allowed roots");
        let raw; try { raw = JSON.parse(await readFile(path, "utf8")); } catch { throw new Error("refused"); }
        const needs = ${JSON.stringify(needs)};
        for (const key of Object.keys(raw)) if (!${JSON.stringify(config)}.includes(key) || needs[key] && !(needs[key] in raw)) throw new Error("refused: " + JSON.stringify(raw));
        const wrong = Object.keys(raw).flatMap(key => raw[key] === "wrong" ? [key] : raw[key]?.wrong ? raw[key].wrong.map(inner => key + "." + inner) : []);
        return ${old ? "{ ...(wrong.length ? { [wrong[0] + 'Error']: 'off' } : {}) }" : "{ problems: wrong.map(section => ({ section, state: 'closed', detail: JSON.stringify(raw) })) }"};
      }`,
    // As in the real one: what throws has only words, and they quote the file; where it is wrong is what the schema says.
    "apps/coordinator/dist/auth.js": `const known = ${JSON.stringify(identity)};
      export const authConfigSchema = { safeParse(value) {
        const issues = value.flatMap((entry, at) => { const keys = Object.keys(entry).filter(key => !known.includes(key));
          return [...known.filter(key => !(key in entry)).map(key => ({ code: "invalid_type", path: [at, key] })), ...(keys.length ? [{ code: "unrecognized_keys", path: [at], keys }] : [])]; });
        return issues.length ? { success: false, error: { issues } } : { success: true, data: value };
      }, parse(value) { if (!this.safeParse(value).success) throw new Error("Invalid identity file. " + JSON.stringify(value)); return value; } };
      export const parseAuthConfig = value => authConfigSchema.parse(value);
      ${old ? "" : "export const readIdentities = text => parseAuthConfig(JSON.parse(text));"}`,
    "packages/contracts/dist/team-spec.js": `export const teamSchema = { safeParse(spec) { const keys = Object.keys(spec).filter(key => !${JSON.stringify(team)}.includes(key));
        const issues = [...(keys.length ? [{ code: "unrecognized_keys", path: [], keys, message: JSON.stringify(spec) }] : []), ...(Array.isArray(spec.members) ? [] : Object.keys(spec.members).map(name => ({ code: "invalid_type", path: ["members", name], message: name })))];
        return issues.length ? { success: false, error: { issues } } : { success: true, data: spec }; } };`,
    "packages/contracts/dist/role-settings.js": `export const roleSettingsSpecSchema = { safeParse(spec) { const keys = Object.keys(spec).filter(key => !${JSON.stringify(role)}.includes(key));
        const issues = [...(keys.length ? [{ code: "unrecognized_keys", path: [], keys, message: JSON.stringify(spec) }] : []), ...(spec.can ?? []).flatMap((one, at) => one === "pr.create" ? [] : [{ code: "invalid_value", path: ["can", at], message: one }]),
          ...(Object.keys(spec).length ? [] : [{ code: "custom", path: [] }])];
        return issues.length ? { success: false, error: { issues } } : { success: true, data: spec }; } };`,
    "node_modules/pg/package.json": '{"main":"index.cjs"}',
    "node_modules/pg/index.cjs": `exports.Client = class { constructor(options) { this.url = options.connectionString; } on() {} async connect() { if (this.url.includes("nobody")) throw Object.assign(new Error("at " + this.url), { code: "ECONNREFUSED" }); }
        async query(sql) { return { rows: /team_revision/.test(sql) ? ${JSON.stringify(rows.map((row, at) => ({ project_id: "p", version: at + 1, ...row })))} : /role_settings_current/.test(sql) ? ${JSON.stringify(settings)}.filter(({ spec }) => spec !== null || !/spec IS NOT NULL/.test(sql)) : [] }; } async end() {} };`,
  };
  for (const [path, text] of Object.entries(files)) if (!lacks.includes(path)) await put(join(dir, path), text);
  return dir;
}
const real = async (argv, { cwd, env = {} }) => (await promisify(execFile)(process.execPath, argv.slice(1), { cwd, env: { ...process.env, EVOLOOP_MACHINE_DIR: "", ...env } })).stdout;
/** What the script says of each of the four, by its short name. */
async function look(older, newer, { integrations, identities, database = "", machine = "" } = {}) {
  const root = dirname(older), args = [];
  for (const [name, value] of Object.entries({ integrations, identities })) if (value !== undefined) { await writeFile(join(root, name), typeof value === "string" ? value : JSON.stringify(value)); args.push(`--${name}`, join(root, name)); }
  const out = await real(["node", SCRIPT, "--older", older, "--newer", newer, ...args], { cwd: root, env: { EVOLOOP_DATABASE_URL: database, EVOLOOP_MACHINE_DIR: machine } });
  assert.doesNotMatch(out, new RegExp(SECRET));
  const said = Object.fromEntries(JSON.parse(out.trim().split("\n").at(-1)).map(({ what, ...said }) => [what, said]));
  // What it says of the directories this machine allows has a test of its own.
  if (!machine) delete said.configuration.roots;
  return said;
}

test("the private configuration: a section the older version does not know is named, and what it says is not", async t => {
  const root = await temp(t), older = await built(join(root, "older"), { needs: { alerts: "runtime" } }), newer = await built(join(root, "newer"), { config: ["alerts", "runtime", "squads", "improvementTasks"] });
  const good = { alerts: SECRET, runtime: SECRET };
  assert.deepEqual((await look(older, newer, { integrations: good })).configuration, { said: "read" });
  // `alerts` stands before the section it needs: that is no reason to name it.
  assert.deepEqual((await look(older, newer, { integrations: { ...good, squads: SECRET, improvementTasks: SECRET } })).configuration, { said: "unread", starts: false, sections: ["squads", "improvementTasks"] });
  assert.deepEqual((await look(older, newer, { integrations: "{ not json" })).configuration, { said: "unread", starts: false, sections: [], why: "it is not valid JSON" });
});

test("a section that the older version would leave closed counts too, unless the version that runs leaves it closed as well", async t => {
  const root = await temp(t), older = await built(join(root, "older")), newer = await built(join(root, "newer"));
  assert.deepEqual((await look(older, newer, { integrations: { alerts: "wrong", runtime: 1 } })).configuration, { said: "read", both: ["alerts"] });
  await rm(join(root, "newer"), { recursive: true });
  const reads = await built(join(root, "newer")); await put(join(reads, "apps/coordinator/dist/configuration.js"), "export const loadIntegrations = async () => ({ problems: [] });");
  assert.deepEqual((await look(older, reads, { integrations: { alerts: "wrong", runtime: 1 } })).configuration, { said: "unread", starts: true, sections: ["alerts"] });
  // Before there was a list of problems, a feature that was off said so beside its section.
  const before = await built(join(root, "before"), { old: true });
  assert.deepEqual((await look(before, reads, { integrations: { alerts: "wrong" } })).configuration, { said: "unread", starts: true, sections: ["alerts"] });
});

test("the identity file: which entry, and nothing that stands in it", async t => {
  const root = await temp(t), newer = await built(join(root, "newer"), { identity: ["actorId", "tokenFingerprint"] });
  for (const old of [false, true]) {
    const older = await built(join(root, `older-${old}`), { old });
    assert.deepEqual((await look(older, newer, { identities: [{ actorId: "a", token: SECRET }] })).identities, { said: "read" });
    assert.deepEqual((await look(older, newer, { identities: [{ actorId: "a", token: SECRET }, { actorId: SECRET, tokenFingerprint: SECRET }] })).identities, { said: "unread", starts: false, sections: ["entry 2"] });
    assert.deepEqual((await look(older, newer, { identities: `[{"token":"${SECRET}"` })).identities, { said: "unread", starts: false, sections: [], why: "it is not valid JSON" });
  }
});

const GROUP = "假的群名甲";
test("only the outermost name is said: what stands further in can be the name of a group", async t => {
  const root = await temp(t), rows = [{ spec: { members: [], squads: { [GROUP]: 1 } }, current: true }, { spec: { members: { [GROUP]: 1 } }, current: false }], database = "postgres://u:p@h/d";
  const older = await built(join(root, "older"), { rows }), newer = await built(join(root, "newer"));
  await put(join(newer, "packages/contracts/dist/team-spec.js"), "export const teamSchema = { safeParse: data => ({ success: true, data }) };");
  // The older one closes something inside `runtime`, and refuses `squads`; an identity has a field named after the group; the team is wrong at the top and further in.
  for (const integrations of [{ runtime: { wrong: [GROUP] } }, { runtime: { wrong: [GROUP] }, squads: { [GROUP]: { [GROUP]: 1 } } }]) {
    await put(join(newer, "apps/coordinator/dist/configuration.js"), "export const loadIntegrations = async () => ({ problems: [] });");
    const said = await look(older, newer, { integrations, identities: [{ actorId: "a", token: "t", [GROUP]: { [GROUP]: 1 } }], database });
    assert.doesNotMatch(JSON.stringify(said), /假|群|名|甲/); assert.ok(said.configuration.sections.includes("runtime")); assert.deepEqual(said.identities.sections, ["entry 1"]); assert.deepEqual(said.teams, { said: "unread", starts: true, sections: ["squads", "members"], why: "in the version in use" });
  }
  // Something else inside the same section is wrong for the newer one: that does not make it the same for both.
  await put(join(newer, "apps/coordinator/dist/configuration.js"), "export const loadIntegrations = async () => ({ problems: [{ section: 'runtime.other' }] });");
  assert.deepEqual((await look(older, newer, { integrations: { runtime: { wrong: [GROUP] } } })).configuration, { said: "unread", starts: true, sections: ["runtime"] });
});

test("the team files: every version counts, also one that is not in use any more", async t => {
  const rows = [{ version: 1, spec: { members: [] }, current: false }, { version: 2, spec: { members: [], squads: [SECRET] }, current: false }, { version: 3, spec: { members: [] }, current: true }], database = "postgres://u:p@h/d";
  const root = await temp(t), older = await built(join(root, "older"), { rows }), newer = await built(join(root, "newer"), { team: ["members", "squads"], rows });
  assert.deepEqual((await look(older, newer, { database })).teams, { said: "unread", starts: true, sections: ["squads"], why: "in the history" });
  await rm(join(root, "older"), { recursive: true }); await built(join(root, "older"), { rows: rows.map(row => ({ ...row, current: row.version === 2 })) });
  assert.equal((await look(older, newer, { database })).teams.why, "in the version in use");
  // Neither reads it: going back makes nothing worse.
  await rm(join(root, "newer"), { recursive: true }); await built(join(root, "newer"), { rows });
  assert.deepEqual((await look(older, newer, { database })).teams, { said: "read", both: ["squads"] });
});

const setting = (role_id, spec, project_id = "p1") => ({ project_id, role_id, spec });
test("the settings of a Role: which section of which Role in which project, and nothing that stands in it", async t => {
  const database = "postgres://u:p@h/d", root = await temp(t), knows = { role: ["can", "runtime", "needs"] };
  const settings = [setting("r1", { can: ["pr.create"] }), setting("r2", { can: ["pr.create"], needs: [SECRET] }), setting("r2", { can: [GROUP], needs: [GROUP] }, "p2"), setting("r3", {}, "p2"), setting("r4", null, "p2")];
  const older = await built(join(root, "older"), { settings }), newer = await built(join(root, "newer"), knows);
  assert.deepEqual((await look(older, newer, { database })).roles, { said: "unread", starts: true, sections: ["needs of Role r2 in project p1", "needs of Role r2 in project p2", "can of Role r2 in project p2", "all of Role r3 in project p2"] });
  // The running version cannot read one of them either: going back changes nothing about that one, and the others count.
  await rm(newer, { recursive: true }); await built(newer, { ...knows, settings: settings.slice(3) });
  assert.deepEqual((await look(older, newer, { database })).roles.sections, ["needs of Role r2 in project p1", "needs of Role r2 in project p2", "can of Role r2 in project p2"]);
  await rm(newer, { recursive: true }); await built(newer, { settings });
  assert.deepEqual((await look(older, newer, { database })).roles, { said: "read", both: ["needs of Role r2 in project p1", "needs of Role r2 in project p2", "can of Role r2 in project p2", "all of Role r3 in project p2"] });
  // The newer one gives no answer: said, and it still counts. The team files are not held up by it.
  await put(join(newer, "packages/contracts/dist/role-settings.js"), "throw new Error()");
  const said = await look(older, newer, { database }); assert.equal(said.roles.said, "unread"); assert.equal(said.roles.compared, false); assert.deepEqual(said.teams, { said: "read" });
});

test("a version from before there were settings of a Role: nothing is lost where none are kept, and where some are it is not known", async t => {
  const database = "postgres://u:p@h/d", root = await temp(t), lacks = ["packages/contracts/dist/role-settings.js"], newer = await built(join(root, "newer"));
  assert.deepEqual((await look(await built(join(root, "none"), { lacks }), newer, { database })).roles, { said: "read" });
  const some = await built(join(root, "some"), { lacks, settings: [setting("r1", { can: ["pr.create"] })] });
  assert.deepEqual((await look(some, newer, { database })).roles, { said: "not looked at", why: "ERR_MODULE_NOT_FOUND" });
  await put(join(some, lacks[0]), "export {};"); assert.equal((await look(some, newer, { database })).roles.why, "roleSettingsSpecSchema is not there");
});

test("what could not be looked at is said, never taken for read, and does not hide the others", async t => {
  const root = await temp(t), older = await built(join(root, "older"), { lacks: ["apps/coordinator/dist/auth.js"] }), newer = await built(join(root, "newer"));
  const said = await look(older, newer, { integrations: { squads: 1 }, identities: [], database: `postgres://u:${SECRET}@nobody/d` });
  assert.equal(said.configuration.said, "unread"); assert.equal(said.identities.said, "not looked at"); assert.match(said.identities.why, /ERR_MODULE_NOT_FOUND/); for (const what of ["teams", "roles"]) assert.deepEqual(said[what], { said: "not looked at", why: "ECONNREFUSED" });
  assert.deepEqual(await look(older, newer), { configuration: { said: "not looked at", why: "config.backup.integrations is not set" }, identities: { said: "not looked at", why: "config.identityFile is not set" }, teams: { said: "not looked at", why: "EVOLOOP_DATABASE_URL is not set" }, roles: { said: "not looked at", why: "EVOLOOP_DATABASE_URL is not set" } });
});

test("a newer version that is broken does not keep the older one from being asked, and one that takes nothing at all is not blamed on a section", async t => {
  const rows = [{ spec: { members: [], squads: 1 }, current: true }], root = await temp(t), older = await built(join(root, "older"), { rows }), newer = await built(join(root, "newer"), { lacks: ["apps/coordinator/dist/configuration.js", "packages/contracts/dist/team-spec.js"] });
  const said = await look(older, newer, { integrations: { squads: 1 }, database: "postgres://h/d" });
  assert.deepEqual([said.configuration.sections, said.teams.sections], [["squads"], ["squads"]]);
  await put(join(older, "apps/coordinator/dist/configuration.js"), `export const loadIntegrations = async () => { throw new Error("${SECRET}"); };`);
  assert.equal((await look(older, newer, { integrations: { squads: 1 } })).configuration.said, "not looked at");
});

test("a version that falls over while it is asked takes nothing of the other's answer with it, nor its own words out", async t => {
  const root = await temp(t), rows = [{ spec: { members: [], squads: 1 }, current: true }], older = await built(join(root, "older"), { rows }), newer = await built(join(root, "newer")), database = "postgres://u:p@h/d", integrations = { squads: 1 };
  const falls = `setTimeout(() => { throw new Error("${SECRET}"); }); await new Promise(() => {}); export const loadIntegrations = 1;`;
  await put(join(newer, "apps/coordinator/dist/configuration.js"), falls); await put(join(newer, "packages/contracts/dist/team-spec.js"), falls);
  const said = await look(older, newer, { integrations, database });
  assert.deepEqual(said.configuration, { said: "unread", starts: false, sections: ["squads"] });
  // What the older one would only go without may have been so all along: that is said, and it still counts.
  assert.deepEqual(said.teams, { said: "unread", starts: true, sections: ["squads"], why: "in the version in use", compared: false });
  assert.deepEqual((await look(older, newer, { integrations: { alerts: "wrong" } })).configuration, { said: "unread", starts: true, sections: ["alerts"], compared: false });
  // The older one itself: what it said before stays, and the rest was not looked at.
  await built(join(root, "newer")); await put(join(older, "packages/contracts/dist/team-spec.js"), falls);
  const half = await promisify(execFile)(process.execPath, [SCRIPT, "--older", older, "--newer", newer, "--integrations", join(root, "integrations")], { cwd: root, env: { ...process.env, EVOLOOP_DATABASE_URL: database, EVOLOOP_MACHINE_DIR: "" } });
  assert.doesNotMatch(half.stdout + half.stderr, new RegExp(SECRET));
  const [configuration, , teams] = JSON.parse(half.stdout.trim().split("\n").at(-1)); assert.equal(configuration.said, "read"); assert.equal(teams.said, "not looked at");
});

test("a long history does not cut the answer off, and what a version prints itself does not hide it", async t => {
  // More than a pipe holds at once, in both answers.
  const root = await temp(t), rows = Array.from({ length: 6000 }, () => ({ spec: { members: Object.fromEntries(Array.from({ length: 5 }, (_, at) => [`m${at}`, 1])), squads: 1 }, current: false }));
  const older = await built(join(root, "older"), { rows }), newer = await built(join(root, "newer"), { rows }), database = "postgres://u:p@h/d";
  assert.deepEqual(await look(older, newer, { integrations: { squads: 1 }, database }), { configuration: { said: "unread", starts: false, sections: ["squads"] }, identities: { said: "not looked at", why: "config.identityFile is not set" }, teams: { said: "read", both: ["squads", "members"] }, roles: { said: "read" } });
  // Half a line without its end, before and after.
  const path = join(older, "apps/coordinator/dist/configuration.js"); await put(path, `process.stdout.write("can-read answer: {half"); ${await readFile(path, "utf8")}`);
  assert.deepEqual((await look(older, newer, { integrations: { squads: 1 } })).configuration, { said: "unread", starts: false, sections: ["squads"] });
});

test("the older version is asked as at its start: the directories this machine allows count", async t => {
  const root = await temp(t), older = await built(join(root, "older"), { roots: true }), newer = await built(join(root, "newer"));
  assert.equal((await look(older, newer, { integrations: { alerts: 1 } })).configuration.said, "read");
  const bare = JSON.parse((await real(["node", SCRIPT, "--older", older, "--newer", newer, "--integrations", join(root, "integrations")], { cwd: root, env: { EVOLOOP_DATABASE_URL: "", EVOLOOP_MACHINE_DIR: "" } })).trim().split("\n").at(-1));
  assert.deepEqual(bare[0], { what: "configuration", said: "read", roots: "not looked at: EVOLOOP_MACHINE_DIR is not set" });
  assert.notEqual((await look(older, newer, { integrations: { alerts: 1 }, machine: join(root, "machine") })).configuration.said, "read");
});

// ---- By the real code --------------------------------------------------------------------------------------------------------------------------------------

const notBuilt = existsSync(join(repoRoot, "apps/coordinator/dist/configuration.js")) ? false : "not built";
const thisTree = async (root, { integrations, identities, database = "", machine = "" }) => {
  await writeFile(join(root, "integrations"), JSON.stringify(integrations)); await writeFile(join(root, "identities"), JSON.stringify(identities));
  const out = await real(["node", SCRIPT, "--older", repoRoot, "--newer", repoRoot, "--integrations", join(root, "integrations"), "--identities", join(root, "identities")], { cwd: root, env: { EVOLOOP_DATABASE_URL: database, EVOLOOP_MACHINE_DIR: machine } });
  assert.doesNotMatch(out, new RegExp(SECRET)); const said = JSON.parse(out.trim().split("\n").at(-1)); if (!machine) delete said[0].roots; return said;
};
const person = more => ({ actorId: SECRET, projectIds: ["00000000-0000-4000-8000-000000000001"], token: `${SECRET}-${"t".repeat(40)}`, ...more });

test("the version in this tree is read by its own code: the names this depends on are still there", { skip: notBuilt }, async t => {
  const root = await temp(t);
  assert.deepEqual((await thisTree(root, { integrations: { sessionStallMinutes: 5 }, identities: [person()] })).slice(0, 2), [{ what: "configuration", said: "read" }, { what: "identities", said: "read" }]);
  assert.deepEqual((await thisTree(root, { integrations: { sessionStallMinutes: 5, notASectionYet: SECRET }, identities: [person(), person({ token: "x".repeat(40), notAFieldYet: SECRET })] })).slice(0, 2),
    [{ what: "configuration", said: "unread", starts: false, sections: ["notASectionYet"] }, { what: "identities", said: "unread", starts: false, sections: ["entry 2"] }]);
});

test("a directory outside those this machine allows closes the section, by the real code", { skip: notBuilt }, async t => {
  const root = await temp(t), projectId = "00000000-0000-4000-8000-000000000001", inside = join(root, "inside"), outside = join(root, "outside"); await mkdir(inside); await mkdir(outside);
  await put(join(root, "machine", "machine.json"), JSON.stringify({ version: 1, hubOrigin: "http://hub.example", machineId: projectId, name: "m", privateKey: SECRET, hubPublicKeys: [{ kid: "k", publicKey: "p" }], allowedRoots: [await realpath(inside)], joinedAt: "2026-01-01" }));
  const integrations = at => ({ repositories: [{ projectId, repositoryId: "r", root: at, allowedPaths: ["docs"] }] }), ask = async (at, machine) => (await thisTree(root, { integrations: integrations(at), identities: [person()], machine }))[0];
  // The same version on both sides, so what it closes it closes for both.
  assert.deepEqual(await ask(await realpath(outside), join(root, "machine")), { what: "configuration", said: "read", both: ["repositories"] });
  for (const [at, machine] of [[inside, join(root, "machine")], [outside, ""]]) assert.deepEqual(await ask(await realpath(at), machine), { what: "configuration", said: "read" });
});

test("the team files and the settings of the Roles come out of a real database, with the real schema", { skip: notBuilt || (process.env.TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set") }, async t => {
  const root = await temp(t), url = process.env.TEST_DATABASE_URL, { default: pg } = await import("pg"), client = new pg.Client({ connectionString: url }), schema = `can_read_${process.pid}`;
  const [view] = (await readFile(join(repoRoot, "packages/adapter-postgres/schema/180_role_settings.sql"), "utf8")).match(/CREATE VIEW role_settings_current[^;]+;/);
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`); await client.query(`CREATE TABLE ${schema}.team_revision (project_id uuid, version integer, spec jsonb)`);
    await client.query(`INSERT INTO ${schema}.team_revision VALUES (gen_random_uuid(), 1, $1), (gen_random_uuid(), 1, NULL)`, [{ notASectionYet: SECRET }]);
    await client.query(`SET search_path TO ${schema}`); await client.query("CREATE TABLE role_settings_revision (project_id uuid, role_id uuid, version integer, spec jsonb)"); await client.query(view);
    // Only what stands now counts: what a Role had before and what was cleared do not.
    const [project, reads, unread, cleared] = [1, 2, 3, 4].map(at => `00000000-0000-4000-8000-00000000000${at}`), odd = { can: ["pr.create"], notASectionYet: SECRET };
    for (const row of [[reads, 1, odd], [reads, 2, { can: ["pr.create"] }], [unread, 1, { can: [] }], [unread, 2, odd], [cleared, 1, odd], [cleared, 2, null]]) await client.query("INSERT INTO role_settings_revision VALUES ($1, $2, $3, $4)", [project, ...row]);
    const there = new URL(url); there.searchParams.set("options", `-csearch_path=${schema}`);
    // The same version on both sides: neither knows it, so it is no reason not to go back, and it is said.
    const [, , teams, roles] = await thisTree(root, { integrations: {}, identities: [person()], database: there.href });
    assert.equal(teams.said, "read", teams.why); assert.ok(teams.both.includes("notASectionYet"), JSON.stringify(teams));
    assert.deepEqual(roles, { what: "roles", said: "read", both: [`notASectionYet of Role ${unread} in project ${project}`] });
  } finally { await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await client.end(); }
});

// ---- In a release and in a rollback ------------------------------------------------------------------------------------------------------------------

/** Two built releases, `new` running after `old`, and a machine on which only the look itself is real. */
async function installed(t, { squads, settings = [] }) {
  const root = await temp(t), rel = join(root, "rel"), rows = [{ version: 1, spec: squads ? { members: [], squads: [SECRET] } : { members: [] }, current: true }];
  await built(join(rel, "old"), { rows, settings }); await built(join(rel, "new"), { team: ["members", "squads"], rows, role: ["can", "runtime", "needs"], settings }); await symlink(join(rel, "new"), join(root, "current"));
  await put(join(root, "integrations"), JSON.stringify({ alerts: SECRET })); await put(join(root, "identities"), JSON.stringify([{ actorId: "a", token: SECRET }]));
  await put(join(root, "state", "release-new.json"), JSON.stringify({ id: "new", previous: join(rel, "old"), releaseDir: join(rel, "new"), steps: [] }));
  const config = { releaseRoot: rel, currentLink: join(root, "current"), stateDir: join(root, "state"), backup: { out: join(root, "bk"), blobRoot: join(root, "blobs"), integrations: join(root, "integrations") }, identityFile: join(root, "identities"),
    database: { name: "d" }, skipTests: true, skipVersionCheck: true, carryAssets: false, hooks: { "wait-idle": ["wait"], stop: ["stop"], start: ["start"], "post-check": ["check"] } };
  const ran = [], lines = [], runner = async (argv, options) => { if (argv[1] === SCRIPT) return real(argv, options); ran.push(argv[0]); return argv[0] === "git" && argv.includes("rev-parse") ? "c".repeat(40) : ""; };
  return { root, rel, config, ran, lines, record: async id => JSON.parse(await readFile(join(root, "state", `release-${id}.json`), "utf8")),
    options: { config, id: "new", execute: true, env: { EVOLOOP_DATABASE_URL: "postgres://u:p@h/d" }, log: line => lines.push(line), runner } };
}

test("a rollback to a version that does not know `squads` is refused while the service still runs", async t => {
  const { root, rel, ran, lines, record, options } = await installed(t, { squads: true });
  await assert.rejects(rollback(options), error => { assert.match(error.message, /^Cannot roll back new: .*team files.*squads/s); assert.match(error.message, /Nothing was stopped/); assert.match(error.message, /--allow-unread/); assert.doesNotMatch(error.message, new RegExp(SECRET)); return true; });
  assert.deepEqual(ran, [], "nothing was run"); assert.equal(await readlink(join(root, "current")), join(rel, "new")); assert.equal((await record("new")).rollbacks, undefined);
  assert.doesNotMatch(lines.join("\n"), new RegExp(SECRET));
  // Whoever knows it and has nothing better goes back all the same; it is in the record.
  await rollback({ ...options, allowUnread: true });
  assert.deepEqual(ran, ["stop", "start", "check"]); assert.equal(await readlink(join(root, "current")), join(rel, "old"));
  const said = lines.findIndex(line => /^WARN .*--allow-unread.*team files \(squads/.test(line)); assert.ok(said >= 0 && said < lines.findIndex(line => /^RUN +rollback stop/.test(line)), lines.join("\n"));
  assert.deepEqual((await record("new")).rollbacks[0].reads.find(({ what }) => what === "teams"), { what: "teams", said: "unread", starts: true, sections: ["squads"], why: "in the version in use" });
});

test("a rollback to a version that cannot read the settings of a Role is refused as well, and says which", async t => {
  const { ran, lines, record, options } = await installed(t, { squads: false, settings: [setting("r1", { can: ["pr.create"] }), setting("r2", { can: ["pr.create"], needs: [SECRET] })] });
  await assert.rejects(rollback(options), error => { assert.match(error.message, /^Cannot roll back new: .*the Role settings \(needs of Role r2 in project p1\): it would start .*`can`/s); assert.doesNotMatch(error.message, new RegExp(`${SECRET}|r1|team files \\(`)); return true; });
  assert.deepEqual(ran, []); assert.ok(lines.some(line => /read by the version before: the private configuration, the identity file, the team files$/.test(line)), lines.join("\n"));
  await rollback({ ...options, allowUnread: true }); assert.deepEqual(ran, ["stop", "start", "check"]);
  assert.deepEqual((await record("new")).rollbacks[0].reads.find(({ what }) => what === "roles"), { what: "roles", said: "unread", starts: true, sections: ["needs of Role r2 in project p1"] });
});

test("a rollback goes on when all four are read, and when they could not be looked at, which it says", async t => {
  const { ran, lines, options, config } = await installed(t, { squads: false });
  await rollback(options); assert.deepEqual(ran, ["stop", "start", "check"]); assert.doesNotMatch(lines.join("\n"), /WARN/);
  assert.ok(lines.some(line => /directories this machine allows.*not looked at: EVOLOOP_MACHINE_DIR is not set/.test(line)), lines.join("\n"));
  const other = await installed(t, { squads: true });
  await rollback({ ...other.options, env: {}, config: { ...other.config, identityFile: undefined, backup: { ...config.backup, integrations: undefined } } });
  assert.deepEqual(other.ran, ["stop", "start", "check"]);
  // Said when it starts and once more when it is done, so that it cannot be taken for read.
  const unknown = other.lines.map((line, at) => /^WARN .*NOT LOOKED AT/.test(line) ? at : -1).filter(at => at >= 0), stop = other.lines.findIndex(line => /^RUN +rollback stop/.test(line)), done = other.lines.findIndex(line => /^RUN +rollback post-check/.test(line));
  assert.equal(unknown.length, 2, other.lines.join("\n")); assert.ok(unknown[0] < stop && unknown[1] > done);
  for (const at of unknown) for (const said of ["the private configuration (config.backup.integrations is not set)", "the identity file (config.identityFile is not set)", "the team files (EVOLOOP_DATABASE_URL is not set)", "the Role settings (EVOLOOP_DATABASE_URL is not set)"]) assert.ok(other.lines[at].includes(said), other.lines[at]);
  assert.ok(!other.lines.some(line => /read by the version before/.test(line)));
  assert.deepEqual((await other.record("new")).rollbacks[0].reads.map(({ said, why }) => [said, /is not set$/.test(why)]), Array(4).fill(["not looked at", true]));
  // One that fails says it as well: it may be why.
  const failing = await installed(t, { squads: false });
  await assert.rejects(rollback({ ...failing.options, env: {}, runner: async (argv, options) => { if (argv[0] === "start") throw new Error("start failed"); return failing.options.runner(argv, options); } }), /start failed/);
  assert.equal(failing.lines.filter(line => /^WARN .*NOT LOOKED AT: the team files/.test(line)).length, 2); assert.ok(failing.lines.some(line => /read by the version before: the private configuration, the identity file$/.test(line)), failing.lines.join("\n"));
  // The look itself fails: said as well, and no reason to leave the broken version running.
  const broken = await installed(t, { squads: true });
  await rollback({ ...broken.options, runner: async (argv, options) => { if (argv[1] === SCRIPT) throw new Error("node exited with 1"); return broken.options.runner(argv, options); } });
  assert.deepEqual(broken.ran, ["stop", "start", "check"]); assert.ok(broken.lines.some(line => /WARN .*NOT LOOKED AT.*node exited with 1/.test(line)));
});

test("a rollback that is only planned looks at nothing and says that it would", async t => {
  const { ran, lines, options } = await installed(t, { squads: true });
  await rollback({ ...options, execute: false, runner: async () => assert.fail("nothing is run") });
  assert.deepEqual(ran, []); assert.match(lines[0], /^PLAN rollback can-read: .*the team files and the Role settings/);
});

test("a release says after its preflight whether the version before can read what is there now, and goes on", async t => {
  const { ran, lines, record, options, rel, root } = await installed(t, { squads: true });
  // `old` runs, and `next` is put in after it.
  await rm(join(root, "current")); await symlink(join(rel, "old"), join(root, "current"));
  const make = async (argv, more) => { if (argv[0] === "sh") await built(join(rel, "next"), { team: ["members", "squads"] }); return options.runner(argv, more); };
  await run({ ...options, id: "next", runner: make, allowOffMain: true });
  assert.ok(ran.includes("stop"), "it is not held up"); const said = lines.findIndex(line => /^WARN .*a rollback to it would be refused.*team files.*squads/.test(line));
  assert.ok(said > lines.findIndex(line => /^RUN +preflight/.test(line)) && said < lines.findIndex(line => /^RUN +wait-idle/.test(line)), lines.join("\n"));
  assert.deepEqual((await record("next")).acceptance.previousReads.map(({ what, said }) => [what, said]), [["configuration", "read"], ["identities", "read"], ["teams", "unread"], ["roles", "read"]]);
});

test("config.identityFile is an absolute path outside the repository", () => {
  const text = identityFile => JSON.stringify({ releaseRoot: "/x/rel", currentLink: "/x/current", stateDir: "/x/state", backup: { out: "/x/bk", blobRoot: "/x/blobs" }, database: { name: "d" }, skipVersionCheck: true, hooks: { "wait-idle": ["a"], stop: ["a"], start: ["a"], "post-check": ["a"] }, identityFile });
  assert.equal(loadConfig(text("/x/identities.json"), "/x/config.json").identityFile, "/x/identities.json"); assert.equal(loadConfig(text(undefined), "/x/config.json").identityFile, undefined);
  for (const wrong of ["identities.json", join(repoRoot, "identities.json"), 5, ""]) assert.throws(() => loadConfig(text(wrong), "/x/config.json"), /identityFile/);
});
