// Source-dependency boundaries of the workspaces (docs/architecture/packages.md, section 3).
// npm hoists every dependency to the root, so an import a workspace never declared still resolves; nothing else stops it.
// This test reads the production sources (src/) of every workspace and fails on:
//   1. a bare import of a package the workspace's own package.json does not declare,
//   2. a relative import that leaves the workspace directory,
//   3. a workspace dependency that the layering does not allow (ALLOWED_WORKSPACE_DEPENDENCIES),
//   4. a coordinator source file that writes to PostgreSQL directly and is not in the recorded list.
// Tests (test/) follow the same two import rules, except for the pairs recorded in TEST_EXCEPTIONS: several suites
// deliberately start the coordinator or the CLI from another workspace. The record can shrink but not grow unnoticed.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Which workspace packages each workspace may depend on. Adding an edge here is an architecture change: update
// docs/architecture/packages.md (rules table and the dependency diagram) in the same pull request.
export const ALLOWED_WORKSPACE_DEPENDENCIES = {
  "@evoloop/contracts": [],
  "@evoloop/core": ["@evoloop/contracts"],
  "@evoloop/ui": [],
  "@evoloop/adapter-postgres": ["@evoloop/contracts", "@evoloop/core"],
  "@evoloop/adapter-codex-app-server": ["@evoloop/contracts"],
  "@evoloop/adapter-claude-agent-sdk": ["@evoloop/contracts"],
  "@evoloop/adapter-git-documents": ["@evoloop/contracts"],
  "@evoloop/adapter-local-blobs": ["@evoloop/contracts"],
  "@evoloop/adapter-wiki-openviking": ["@evoloop/contracts"],
  "@evoloop/connector-feishu": ["@evoloop/contracts"],
  "@evoloop/connector-wechat": [],
  "@evoloop/trace-files": [],
  "@evoloop/coordinator": [
    "@evoloop/contracts", "@evoloop/core", "@evoloop/adapter-postgres", "@evoloop/adapter-codex-app-server",
    "@evoloop/adapter-claude-agent-sdk", "@evoloop/adapter-git-documents", "@evoloop/adapter-local-blobs",
    "@evoloop/adapter-wiki-openviking", "@evoloop/connector-feishu", "@evoloop/connector-wechat", "@evoloop/trace-files",
  ],
  "@evoloop/workbench": ["@evoloop/contracts", "@evoloop/ui"],
  "@evoloop/desktop": ["@evoloop/contracts", "@evoloop/ui"],
  "@evoloop/cli": ["@evoloop/contracts"],
  "@evoloop/hub": [],
  // Knows nothing of evoLoop and is taken in through its command line only (docs/architecture/packages.md).
  "agent-canvas": [],
};

// Of a package on the right, the workspace on the left takes these entries and no other. trace-files reads the desktop's records from the files of this
// machine; the service takes only what covers keys and passwords, and must never come to read those files.
export const ALLOWED_ENTRIES = { "@evoloop/coordinator": { "@evoloop/trace-files": ["@evoloop/trace-files/mask"] } };

// Coordinator modules that run INSERT/UPDATE/DELETE themselves instead of going through adapter-postgres.
// Only lease.ts does: the single-writer lease lives on its own dedicated connection, by design. Everything else writes
// through functions exported by packages/adapter-postgres.
export const COORDINATOR_DIRECT_WRITES = [
  "apps/coordinator/src/lease.ts",
];

// What test/ directories do today against rules 1 and 2. `undeclared` lists packages a workspace's tests import without
// declaring them (they resolve through the root); `reaches` lists the other directories its tests import by relative path.
// An entry that no longer occurs fails the test, so the record stays exact.
export const TEST_EXCEPTIONS = {
  "packages/adapter-postgres": { undeclared: ["@evoloop/adapter-codex-app-server", "fastify"], reaches: ["apps/cli", "apps/coordinator", "packages/core", "scripts"] },
  "apps/coordinator": { undeclared: [], reaches: ["apps/cli", "packages/adapter-codex-app-server", "scripts"] },
  "apps/workbench": { undeclared: ["@evoloop/core", "@playwright/test", "fastify", "playwright", "playwright-core"], reaches: ["apps/coordinator", "scripts"] },
};

const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const IMPORTS = [
  /^[ \t]*(?:import|export)\b[^;'"`]*?\bfrom\s*["']([^"'\n]+)["']/gm,
  /^[ \t]*import\s*["']([^"'\n]+)["']/gm,
  /\bimport\(\s*["']([^"'\n]+)["']\s*\)/g,
];
const SQL_WRITE = /\b(INSERT\s+INTO|UPDATE\s+[a-z_]+(?:\s+[a-z])?\s+SET|DELETE\s+FROM)\b/i;

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    if (name === "node_modules" || name === "dist") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (SOURCE.test(name)) out.push(path);
  }
  return out;
}

export function importsOf(text) {
  const found = new Set();
  for (const pattern of IMPORTS) for (const match of text.matchAll(pattern)) found.add(match[1]);
  return [...found];
}

const packageName = specifier => (specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0]);
const isBuiltin = specifier => specifier.startsWith("node:") || builtinModules.includes(packageName(specifier));

export function workspaces(base = root) {
  return ["packages", "apps"].flatMap(group => readdirSync(join(base, group)).sort().map(name => join(group, name)))
    .filter(dir => existsSync(join(base, dir, "package.json")))
    .map(dir => ({ dir, manifest: JSON.parse(readFileSync(join(base, dir, "package.json"), "utf8")) }));
}

/** The directory a path outside a workspace belongs to: its workspace ("apps/cli") or its top-level folder ("scripts"). */
const ownerOf = path => (/^(apps|packages)\//.test(path) ? path.split("/").slice(0, 2).join("/") : path.split("/")[0]);

/** What one workspace's test/ imports against rules 1 and 2: undeclared packages and directories reached by path. */
export function testImports({ dir, manifest }, base = root) {
  const rootManifest = JSON.parse(readFileSync(join(base, "package.json"), "utf8"));
  const declared = new Set([manifest.name, ...Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies,
    ...manifest.devDependencies, ...rootManifest.dependencies, ...rootManifest.devDependencies })]);
  const undeclared = new Set(), reaches = new Set();
  for (const file of walk(join(base, dir, "test"))) {
    for (const specifier of importsOf(readFileSync(file, "utf8"))) {
      if (specifier.startsWith(".")) {
        const target = relative(base, normalize(join(dirname(file), specifier)));
        if (target !== dir && !target.startsWith(`${dir}/`)) reaches.add(ownerOf(target));
      } else if (!isBuiltin(specifier) && !declared.has(packageName(specifier))) undeclared.add(packageName(specifier));
    }
  }
  return { undeclared: [...undeclared].sort(), reaches: [...reaches].sort() };
}

/** Violations of rules 1 and 2 in one workspace's src/, as readable lines. */
export function sourceViolations({ dir, manifest }, base = root) {
  const declared = new Set([manifest.name, ...Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })]);
  const problems = [];
  for (const file of walk(join(base, dir, "src"))) {
    const shown = relative(base, file);
    for (const specifier of importsOf(readFileSync(file, "utf8"))) {
      if (specifier.startsWith(".")) {
        const target = relative(base, normalize(join(dirname(file), specifier)));
        if (target !== dir && !target.startsWith(`${dir}/`)) problems.push(`${shown} imports ${specifier}, which leaves ${dir}`);
      } else if (!isBuiltin(specifier) && !declared.has(packageName(specifier))) {
        problems.push(`${shown} imports ${packageName(specifier)}, which ${dir}/package.json does not declare`);
      }
    }
  }
  return problems;
}

test("every workspace is listed in the allowed-dependency table", () => {
  assert.deepEqual(workspaces().map(w => w.manifest.name).sort(), Object.keys(ALLOWED_WORKSPACE_DEPENDENCIES).sort());
});

test("a workspace declares only the workspace packages its layer may depend on", () => {
  const problems = [];
  for (const { dir, manifest } of workspaces()) {
    const allowed = new Set(ALLOWED_WORKSPACE_DEPENDENCIES[manifest.name] ?? []);
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }))
      if (name.startsWith("@evoloop/") && !allowed.has(name)) problems.push(`${dir} depends on ${name}`);
  }
  assert.deepEqual(problems, [], "a new edge between workspaces needs ALLOWED_WORKSPACE_DEPENDENCIES and docs/architecture/packages.md updated");
});

test("production sources import only declared packages and never reach into another workspace by path", () => {
  const problems = workspaces().flatMap(workspace => sourceViolations(workspace));
  assert.deepEqual(problems, [], "declare the dependency in the workspace's own package.json, or import the other workspace by its package name");
});

test("the coordinator takes of trace-files only what covers keys and passwords, and that part reads no files", () => {
  const taken = {};
  for (const { dir, manifest } of workspaces()) for (const [name, entries] of Object.entries(ALLOWED_ENTRIES[manifest.name] ?? {}))
    taken[name] = [...new Set(["src", "test"].flatMap(part => walk(join(root, dir, part))).flatMap(file => importsOf(readFileSync(file, "utf8"))).filter(from => packageName(from) === name && !entries.includes(from)))];
  assert.deepEqual(taken, { "@evoloop/trace-files": [] });
  const from = join(root, "packages/trace-files"), entry = JSON.parse(readFileSync(join(from, "package.json"), "utf8")).exports["./mask"];
  const seen = new Set(), look = file => { if (seen.has(file)) return; seen.add(file);
    for (const next of importsOf(readFileSync(file, "utf8"))) { assert.ok(next.startsWith("./"), `${relative(root, file)} imports ${next}`); look(join(dirname(file), next.replace(/\.js$/, ".ts"))); } };
  look(join(from, entry.replace("./dist/", "src/").replace(/\.js$/, ".ts")));
  assert.deepEqual([...seen].map(file => relative(from, file)).sort(), ["src/chat.ts", "src/mask.ts", "src/nearby.ts", "src/passwords.ts"]);
});

test("tests import undeclared packages or other directories only where TEST_EXCEPTIONS records it", () => {
  const actual = {};
  for (const workspace of workspaces()) {
    const found = testImports(workspace);
    if (found.undeclared.length || found.reaches.length) actual[workspace.dir] = found;
  }
  assert.deepEqual(actual, TEST_EXCEPTIONS,
    "a new entry means a test imports something its workspace does not declare or reaches into another directory: declare it as a devDependency or import by package name; a missing entry means the exception is gone, so delete it from TEST_EXCEPTIONS");
});

test("only the recorded coordinator modules write to PostgreSQL directly", () => {
  const writers = walk(join(root, "apps/coordinator/src")).filter(file => SQL_WRITE.test(readFileSync(file, "utf8"))).map(file => relative(root, file));
  assert.deepEqual(writers.filter(path => !COORDINATOR_DIRECT_WRITES.includes(path)), [],
    "new writes belong in packages/adapter-postgres behind a port; do not add to COORDINATOR_DIRECT_WRITES without recording why in docs/architecture/packages.md");
  assert.deepEqual(COORDINATOR_DIRECT_WRITES.filter(path => !writers.includes(path)), [], "these no longer write directly: remove them from COORDINATOR_DIRECT_WRITES");
});

test("the import scanner reads static, side-effect and dynamic imports and ignores text inside strings", () => {
  const text = [
    'import a from "one";',
    "import type { B } from '@scope/two/sub';",
    'export * from "./three.js";',
    'import "four/register";',
    'const x = await import("five");',
    'const sql = `SELECT 1 from "six"`;',
    'const note = "there is no roadmap; import nothing from \'seven\'";',
  ].join("\n");
  assert.deepEqual(importsOf(text).sort(), ["./three.js", "@scope/two/sub", "five", "four/register", "one"]);
});
