import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { describeOpenPrConflicts, openPrMigrationConflicts } from "./lib/migration-numbers.mjs";
import { readOpenPrState } from "./check-open-pr-migrations.mjs";

const M = "packages/adapter-postgres/migrations", S = "packages/adapter-postgres/schema";
const pr = (number, title, files, isDraft = false) => ({ number, title, isDraft, files: files.map(path => ({ path })) });
const pair = (n, name) => [`${M}/${n}_${name}.mjs`, `${S}/${n}_${name}.sql`];
const MAIN = [...pair("109", "relay"), ...pair("110", "ops_alert")];

test("O1. two open PRs that take the same number are reported with both PRs named, whatever the names are", () => {
  const prs = [pr(442, "session unusable ready", [...pair("111", "session_unusable"), "docs/x.md"]), pr(448, "ops alert", pair("111", "ops_alert_again")), pr(450, "other", pair("112", "other"))];
  const { conflicts, next } = openPrMigrationConflicts({ prs, mainFiles: MAIN });
  assert.deepEqual(conflicts.map(item => [item.number, item.prs.map(p => p.number)]), [["111", [442, 448]]]);
  assert.deepEqual(conflicts[0].prs[0].files.sort(), ["migrations/111_session_unusable.mjs", "schema/111_session_unusable.sql"]);
  assert.equal(next, "113", "a number nobody holds: past main and past every open PR");
  const text = describeOpenPrConflicts({ conflicts, next });
  assert.match(text, /迁移号 111 同时被多个开放 PR 使用/);
  assert.match(text, /PR #442 session unusable ready/); assert.match(text, /PR #448 ops alert/);
  assert.match(text, /下一个没人用的号:113/);
});

test("O2. one PR alone on a number is not reported, nor is a PR that edits a migration main already has, nor the PR's own two files (.mjs + .sql)", () => {
  const prs = [pr(1, "a", pair("111", "a")), pr(2, "b", pair("112", "b")), pr(3, "edit", [`${M}/110_ops_alert.mjs`, `${S}/110_ops_alert.sql`]), pr(4, "no migration", ["apps/x.ts"])];
  assert.deepEqual(openPrMigrationConflicts({ prs, mainFiles: MAIN }).conflicts, []);
  assert.deepEqual(openPrMigrationConflicts({ prs: [], mainFiles: MAIN }).conflicts, []);
});

test("O3. a number that main already holds is not a conflict between PRs (that is check:migrations' job); only open PR against open PR", () => {
  const prs = [pr(1, "a", pair("110", "late_a")), pr(2, "b", pair("110", "late_b"))];
  const { conflicts } = openPrMigrationConflicts({ prs, mainFiles: [...MAIN, `${M}/110_ops_alert.mjs`] });
  assert.equal(conflicts.length, 1, "both PRs take 110 with files main does not have: still a conflict between them");
  const onlyMain = openPrMigrationConflicts({ prs: [pr(1, "a", [`${M}/110_ops_alert.mjs`])], mainFiles: MAIN });
  assert.deepEqual(onlyMain.conflicts, []);
});

test("O4. --pr limits the answer to the conflicts that involve that PR; drafts count and are marked; three PRs on one number are all named", () => {
  const prs = [pr(1, "a", pair("111", "a")), pr(2, "b", pair("111", "b"), true), pr(3, "c", pair("111", "c")), pr(7, "x", pair("115", "x")), pr(8, "y", pair("115", "y"))];
  const all = openPrMigrationConflicts({ prs, mainFiles: MAIN });
  assert.deepEqual(all.conflicts.map(item => [item.number, item.prs.map(p => p.number)]), [["111", [1, 2, 3]], ["115", [7, 8]]]);
  const mine = openPrMigrationConflicts({ prs, mainFiles: MAIN, only: 8 });
  assert.deepEqual(mine.conflicts.map(item => item.number), ["115"]);
  assert.deepEqual(openPrMigrationConflicts({ prs, mainFiles: MAIN, only: 99 }).conflicts, []);
  assert.match(describeOpenPrConflicts(all), /PR #2（草稿）|PR #2\(草稿\)/);
});

function page(prs, totalCount = prs.length, endCursor = null) {
  return JSON.stringify({data: {repository: {pullRequests: {totalCount, pageInfo: {endCursor, hasNextPage: endCursor !== null},
    nodes: prs.map(pr => ({...pr, changedFiles: pr.files.length, files: {nodes: pr.files}}))}}}});
}

test("O5. readOpenPrState asks gh for the open PRs with their files and git for the base branch's migration files", () => {
  const calls = [];
  const exec = (file, args) => { calls.push([file, ...args]); return file === "gh" ? page([pr(1, "a", pair("111", "a"))]) : `${MAIN.join("\n")}\n`; };
  const state = readOpenPrState({ repo: "o/r", exec });
  assert.deepEqual(state.mainFiles, MAIN); assert.equal(state.prs.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ["gh", "api", "graphql"]);
  assert.ok(calls[0].includes("owner=o") && calls[0].includes("name=r"));
  assert.deepEqual(calls[1].slice(0, 5), ["git", "ls-tree", "-r", "--name-only", "origin/main"]);
});

test("O6. the command: exit 1 naming both PRs for a clash that involves --pr, exit 0 when only other PRs clash, exit 2 when gh cannot answer", () => {
  const bin = mkdtempSync(join(tmpdir(), "gh-")), data = join(bin, "prs.json");
  after(() => rmSync(bin, { recursive: true, force: true }));
  const prs = [pr(442, "mine", pair("111", "mine")), pr(448, "theirs", pair("111", "theirs")), pr(500, "alone", pair("120", "alone")), pr(600, "p", pair("130", "p")), pr(601, "q", pair("130", "q"))];
  writeFileSync(data, page(prs));
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n[ -f "${join(bin, "broken")}" ] && { echo boom >&2; exit 1; }\ncat "${data}"\n`); chmodSync(join(bin, "gh"), 0o755);
  const run = (...args) => spawnSync(process.execPath, ["scripts/check-open-pr-migrations.mjs", "--base", "HEAD", ...args], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  const clash = run("--pr", "442");
  assert.equal(clash.status, 1); assert.match(clash.stderr, /PR #442 mine/); assert.match(clash.stderr, /PR #448 theirs/);
  const other = run("--pr", "500");
  assert.equal(other.status, 0); assert.match(other.stdout, /No open pull request shares a migration number with #500/);
  assert.equal(run().status, 1, "without --pr every clash counts");
  writeFileSync(join(bin, "broken"), "");
  const broken = run("--pr", "442");
  assert.equal(broken.status, 2); assert.match(broken.stderr, /could not run/);
});

test("open migration inventory includes a conflict beyond PR 200 and refuses an incomplete last page", () => {
  const prs = Array.from({length: 201}, (_, i) => pr(i + 1, "candidate", i === 0 || i === 200 ? pair("111", "new") : []));
  const read = truncate => readOpenPrState({repo: "o/r", exec(file, args) {
    if (file === "git") return "";
    const start = Number(args.find(arg => arg.startsWith("after="))?.slice(6) ?? 0);
    const next = start + 50;
    return page(prs.slice(start, next), prs.length, next < prs.length && !(truncate && next === 200) ? String(next) : null);
  }});
  assert.deepEqual(openPrMigrationConflicts({...read(false), only: 1}).conflicts[0].prs.map(p => p.number), [1, 201]);
  assert.throws(() => read(true), /清单数量不符/);
});

const HEAD = "a".repeat(40);
/** The inventory page as GitHub sends it for a large PR: the true count, and only the first 100 paths. */
function largeInventory(prs) {
  const response = JSON.parse(page(prs.map(item => ({ ...item, files: [] }))));
  response.data.repository.pullRequests.nodes.forEach((node, i) =>
    Object.assign(node, { headRefOid: HEAD, changedFiles: prs[i].files.length, files: { nodes: prs[i].files.slice(0, 100) } }));
  return response;
}
/** One page of one PR's files, 100 at a time, the way the per-PR query answers. */
function filesPage(files, after = 0, extra = {}) {
  const end = after + 100;
  return { data: { repository: { pullRequest: { headRefOid: HEAD, changedFiles: files.length,
    files: { pageInfo: { hasNextPage: end < files.length, endCursor: String(end) }, nodes: files.slice(after, end) }, ...extra } } } };
}
const argValue = (args, name) => args.find(arg => arg.startsWith(`${name}=`))?.slice(name.length + 1);
/** 250 files with the migration pair past the 100th: GitHub's one-shot lists never reach it. */
const largeFiles = number => Array.from({ length: 250 }, (_, i) => ({ path: i === 150 ? `${M}/${number}_big.mjs` : i === 151 ? `${S}/${number}_big.sql` : `src/file-${i}` }));

test("a PR with more than 100 files is read page by page, so its migration past the 100th is seen", () => {
  const big = pr(7, "large", []);
  big.files = largeFiles("111");
  const prs = [big, pr(8, "small", pair("111", "small"))];
  const asked = [];
  const read = (answer = {}) => readOpenPrState({ repo: "o/r", exec(file, args) {
    if (file === "git") return "";
    // `gh pr view --json files` stops at 100 whatever the PR holds.
    if (args[0] === "pr") return JSON.stringify({ files: big.files.slice(0, 100), changedFiles: 250, headRefOid: HEAD });
    if (argValue(args, "number") === undefined) return JSON.stringify(largeInventory(prs));
    const after = Number(argValue(args, "after") ?? 0);
    asked.push(after);
    return JSON.stringify(filesPage(answer.files ?? big.files, after, answer.extra?.(after)));
  } });
  const state = read();
  assert.equal(state.prs[0].files.length, 250);
  assert.deepEqual(asked, [0, 100, 200]);
  assert.deepEqual(openPrMigrationConflicts(state).conflicts.map(item => [item.number, item.prs.map(p => p.number)]), [["111", [7, 8]]]);
  // Reading it all loosens nothing: a short or repeated list, or a PR that moved between two pages, is still refused.
  assert.throws(() => read({ files: big.files.slice(0, 249), extra: () => ({ changedFiles: 250 }) }), /清单不完整/);
  assert.throws(() => read({ files: [...big.files.slice(0, 249), big.files[0]] }), /清单不完整/);
  assert.throws(() => read({ extra: after => after === 200 ? { headRefOid: "b".repeat(40) } : {} }), /已变化/);
  assert.throws(() => read({ extra: after => after === 100 ? { changedFiles: 251 } : {} }), /已变化/);
  assert.throws(() => read({ extra: after => ({ files: { pageInfo: { hasNextPage: true, endCursor: "same" }, nodes: big.files.slice(after, after + 100) } }) }), /分页不完整/);
});

test("the command, with --pr and with --local, reads past 100 files of an open PR", () => {
  const bin = mkdtempSync(join(tmpdir(), "gh-")), data = join(bin, "answers.json");
  after(() => rmSync(bin, { recursive: true, force: true }));
  const big = pr(7, "large", []);
  big.files = largeFiles("900");
  writeFileSync(data, JSON.stringify({ inventory: largeInventory([big]), pages: { 0: filesPage(big.files, 0), 100: filesPage(big.files, 100), 200: filesPage(big.files, 200) },
    view: { files: big.files.slice(0, 100), changedFiles: 250, headRefOid: HEAD } }));
  writeFileSync(join(bin, "gh"), `#!${process.execPath}
const answers = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(data)}, "utf8"));
const args = process.argv.slice(2), value = name => args.find(arg => arg.startsWith(name + "="))?.slice(name.length + 1);
const out = args[0] === "pr" ? answers.view : value("number") === undefined ? answers.inventory : answers.pages[value("after") ?? 0];
process.stdout.write(JSON.stringify(out));
`); chmodSync(join(bin, "gh"), 0o755);
  for (const [args, says] of [[["--pr", "7"], /with #7 \(1 open PRs read\)\. Next free number: 901/], [["--local"], /Next free number: 901/]]) {
    const result = spawnSync(process.execPath, ["scripts/check-open-pr-migrations.mjs", "--base", "HEAD", ...args], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
    assert.match(result.stdout, says);
  }
});
