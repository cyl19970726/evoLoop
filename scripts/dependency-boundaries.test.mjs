// Source-dependency boundaries of the workspaces (docs/architecture/packages.md, section 3).
// npm hoists every dependency to the root, so an import a workspace never declared still resolves; nothing else stops it.
// This test reads the production sources (src/) of every workspace and fails on:
//   1. a bare import of a package the workspace's own package.json does not declare,
//   2. a relative import that leaves the workspace directory,
//   3. a workspace dependency that the layering does not allow (ALLOWED_WORKSPACE_DEPENDENCIES),
//   4. a coordinator source file that writes to PostgreSQL directly and is not in the recorded list.
// Tests (test/) are not checked: several suites deliberately start the coordinator or the CLI from another workspace.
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
  "@evoloop/coordinator": [
    "@evoloop/contracts", "@evoloop/core", "@evoloop/adapter-postgres", "@evoloop/adapter-codex-app-server",
    "@evoloop/adapter-claude-agent-sdk", "@evoloop/adapter-git-documents", "@evoloop/adapter-local-blobs",
    "@evoloop/adapter-wiki-openviking", "@evoloop/connector-feishu", "@evoloop/connector-wechat",
  ],
  "@evoloop/workbench": ["@evoloop/contracts", "@evoloop/ui"],
  "@evoloop/cli": ["@evoloop/contracts"],
  "@evoloop/hub": [],
};

// Coordinator modules that run INSERT/UPDATE/DELETE themselves instead of going through adapter-postgres.
// The rule is that writes go through core and adapter-postgres; these exist today and are recorded so the list cannot
// grow unnoticed. Remove a path when its writes move into adapter-postgres; a path that no longer writes fails the test.
// lease.ts is the single-writer lease on its own dedicated connection and stays here by design.
export const COORDINATOR_DIRECT_WRITES = [
  "apps/coordinator/src/acceptance-relay/service.ts",
  "apps/coordinator/src/client-errors/index.ts",
  "apps/coordinator/src/drain/service.ts",
  "apps/coordinator/src/lease.ts",
  "apps/coordinator/src/ops-alerts/pump.ts",
  "apps/coordinator/src/runtime/compaction.ts",
  "apps/coordinator/src/scheduling/direct-dispatch.ts",
  "apps/coordinator/src/session-attention/pump.ts",
];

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
