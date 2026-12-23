#!/usr/bin/env node
// Before merge: fails when another OPEN pull request takes the same migration number as this one (or, without --pr, when any two open PRs do).
// `check:migrations` looks at one merged tree and cannot see two open PRs that were both branched before either landed (#442 and #448 both took 110).
//   node scripts/check-open-pr-migrations.mjs [--pr NUMBER] [--repo OWNER/NAME] [--base origin/main]
//   node scripts/check-open-pr-migrations.mjs --local     before opening the PR: this branch's new migrations against every open PR
// Needs the gh CLI with read access to the repository's pull requests (in CI: GH_TOKEN) and the base branch fetched.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { describeOpenPrConflicts, openPrMigrationConflicts } from "./lib/migration-numbers.mjs";
import { ownMigrationFiles } from "./lib/renumber-migration.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

// Compare the actual paths with GitHub's independent changed-file count. A truncated
// list cannot establish that a candidate (or another open PR) has no migration.
export function checkedPrFiles(pr) {
  if (!Array.isArray(pr.files) || pr.files.length !== pr.changedFiles ||
      pr.files.some(file => typeof file?.path !== "string" || !file.path) ||
      new Set(pr.files.map(file => file.path)).size !== pr.files.length)
    throw Error(`PR #${pr.number} 的文件清单不完整，无法核对迁移号`);
  return pr.files;
}

const inventoryQuery = `query($owner:String!, $name:String!, $after:String) {
  repository(owner:$owner,name:$name) {
    pullRequests(states:OPEN,first:50,after:$after,orderBy:{field:CREATED_AT,direction:ASC}) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes { number title isDraft headRefName headRefOid changedFiles files(first:100) { nodes { path } } }
    }
  }
}`;

const prFilesQuery = `query($owner:String!, $name:String!, $number:Int!, $after:String) {
  repository(owner:$owner,name:$name) {
    pullRequest(number:$number) { headRefOid changedFiles files(first:100,after:$after) { pageInfo { hasNextPage endCursor } nodes { path } } }
  }
}`;

// Every file of one large PR, page by page: GitHub gives at most 100 at a time, and `gh pr view --json files` stops there.
// Each page must still show the head and the file count the inventory saw.
function readAllPrFiles(run, node, owner, name) {
  const files = [], cursors = new Set();
  let after;
  do {
    const detail = JSON.parse(run("gh", ["api", "graphql", "-f", `query=${prFilesQuery}`, "-F", `owner=${owner}`, "-F", `name=${name}`,
      "-F", `number=${node.number}`, ...(after ? ["-f", `after=${after}`] : [])])).data.repository.pullRequest;
    if (detail.headRefOid !== node.headRefOid || detail.changedFiles !== node.changedFiles) throw Error(`PR #${node.number} 在核对文件时已变化`);
    const { nodes, pageInfo } = detail.files ?? {};
    if (!Array.isArray(nodes) || typeof pageInfo?.hasNextPage !== "boolean") throw Error(`PR #${node.number} 的文件清单不完整，无法核对迁移号`);
    files.push(...nodes);
    if (!pageInfo.hasNextPage) return files;
    after = pageInfo.endCursor;
    if (!after || cursors.has(after)) throw Error(`PR #${node.number} 的文件清单分页不完整`);
    cursors.add(after);
  } while (true);
}

/** Reads the open PRs and the base branch's migration files; `exec` is replaced in tests. */
export function readOpenPrState({ repo, base = "origin/main", exec = execFileSync } = {}) {
  const run = (file, args) => exec(file, args, { encoding: "utf8", maxBuffer: 128 << 20, cwd: root });
  const [owner, name] = repo ? repo.split("/") : ["{owner}", "{repo}"];
  const prs = [];
  const numbers = new Set(), cursors = new Set();
  let after, expected;
  do {
    const page = JSON.parse(run("gh", ["api", "graphql", "-f", `query=${inventoryQuery}`,
      "-F", `owner=${owner}`, "-F", `name=${name}`, ...(after ? ["-f", `after=${after}`] : [])])).data.repository.pullRequests;
    expected ??= page.totalCount;
    if (!Number.isSafeInteger(expected) || expected !== page.totalCount || typeof page.pageInfo?.hasNextPage !== "boolean")
      throw Error("开放 PR 清单已变化或不完整");
    for (const node of page.nodes) {
      if (!Number.isSafeInteger(node.number) || numbers.has(node.number)) throw Error("开放 PR 清单含无效或重复的编号");
      numbers.add(node.number);
      const pr = { ...node, files: node.changedFiles > 100 ? readAllPrFiles(run, node, owner, name) : node.files?.nodes };
      checkedPrFiles(pr);
      prs.push(pr);
    }
    after = page.pageInfo.endCursor;
    if (!page.pageInfo.hasNextPage) break;
    if (!after || cursors.has(after)) throw Error("开放 PR 清单分页不完整");
    cursors.add(after);
  } while (true);
  if (prs.length !== expected) throw Error("开放 PR 清单数量不符，无法核对迁移号");
  const mainFiles = run("git", ["ls-tree", "-r", "--name-only", base, "--", "packages/adapter-postgres/migrations", "packages/adapter-postgres/schema"]).split("\n").filter(Boolean);
  return { prs, mainFiles };
}

const isMain = () => process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain()) {
  const { values } = parseArgs({ options: { pr: { type: "string" }, repo: { type: "string" }, base: { type: "string", default: "origin/main" }, local: { type: "boolean", default: false } } });
  let only = values.pr === undefined ? null : Number(values.pr);
  if (only !== null && !Number.isInteger(only)) { console.error("--pr must be a pull request number"); process.exit(2); }
  try {
    const state = readOpenPrState({ repo: values.repo ?? process.env.GITHUB_REPOSITORY, base: values.base });
    if (values.local) {
      // This branch, before (or without) a PR: its new migration files stand in as a PR numbered 0. An open PR from the same branch is replaced by it.
      const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
      const { own } = ownMigrationFiles(root, values.base);
      state.prs = [...state.prs.filter(pr => pr.headRefName !== branch), { number: 0, title: `本分支 ${branch}（还没有 PR 或本地未推送的改动）`, isDraft: false,
        files: own.map(file => ({ path: file.path })) }];
      only = 0;
    }
    const result = openPrMigrationConflicts({ ...state, only });
    if (result.conflicts.length) { console.error(describeOpenPrConflicts(result)); process.exit(1); }
    console.log(`No open pull request shares a migration number${only === null ? "" : ` with #${only}`} (${state.prs.length} open PRs read). Next free number: ${result.next}.`);
  } catch (error) { console.error(`open PR migration check could not run: ${String(error.message).split("\n")[0]}`); process.exit(2); }
}
