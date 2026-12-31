#!/usr/bin/env node
/**
 * Answers as `gh` does for the few things asked of it here, about pull requests kept in <stand>/gh/prs.json. The branch heads are read from the
 * stand's own remote with git, so a pull request says what was really pushed. Every call is written to <stand>/gh/calls.log, and anything not
 * understood fails loudly. A merge moves the base branch of that remote. `stand.ts set <directory> gh=down` makes every call fail as with no network.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.env.EVOLOOP_STAND_ROOT, args = process.argv.slice(2), at = (...name) => join(root, ...name);
appendFileSync(at("gh", "calls.log"), `${new Date().toISOString()} ${JSON.stringify(args)} in ${process.cwd()}\n`);
const fail = message => { process.stderr.write(`${message}\n`); process.exit(1); };
if (existsSync(at("switch", "gh")) && readFileSync(at("switch", "gh"), "utf8").trim() === "down") fail("error connecting to api.github.com");

const git = (...command) => execFileSync("git", command, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
const value = name => { const found = args.indexOf(name); if (found >= 0) return args[found + 1]; return args.find(arg => arg.startsWith(`${name}=`))?.slice(name.length + 1); };
const book = at("gh", "prs.json"), all = () => existsSync(book) ? JSON.parse(readFileSync(book, "utf8")) : [], save = list => writeFileSync(book, JSON.stringify(list, null, 2));
const current = () => git("rev-parse", "--abbrev-ref", "HEAD");

/** What a diff with `--numstat` says is on a pull request. */
const changes = numstat => {
  const files = numstat.split("\n").filter(Boolean).map(line => { const [added, removed, path] = line.split("\t"); return { path, additions: Number(added) || 0, deletions: Number(removed) || 0 }; });
  const sum = key => files.reduce((total, file) => total + file[key], 0);
  return { files, changedFiles: files.length, additions: sum("additions"), deletions: sum("deletions") };
};
const numstat = ["-c", "core.quotepath=false", "diff", "--numstat", "--no-renames"];

/** The fields `--json` asked for, with what git knows now. */
const shown = pr => {
  const head = git("ls-remote", "origin", `refs/heads/${pr.headRefName}`).split("\t")[0] || pr.headRefOid;
  const commits = head ? git("rev-list", `origin/${pr.baseRefName}..${head}`).split("\n").filter(Boolean).map(oid => ({ oid })) : [];
  // What is on the pull request: the branch against where it left the base.
  const size = changes(head ? git(...numstat, `origin/${pr.baseRefName}...${head}`) : "");
  // Once merged it keeps the commits and the changes it brought, which are no longer ahead of the base.
  // What `stand.ts pr <directory> checks` said of this commit: after a push nothing has begun yet, as on GitHub.
  const { said = [], mergeable = "MERGEABLE" } = pr.checks?.head === head ? pr.checks : {};
  const whole = { ...pr, headRefOid: head, commits, ...size, statusCheckRollup: said, mergeable, isDraft: false, ...(pr.merged ?? {}) };
  const fields = value("--json");
  return fields ? Object.fromEntries(fields.split(",").map(name => [name, whole[name] ?? null])) : whole;
};
const find = which => {
  const list = all();
  if (which && /^\d+$/.test(which)) return list.find(pr => pr.number === Number(which));
  const url = list.find(pr => pr.url === which);
  if (url) return url;
  const branch = which ?? current();
  return list.filter(pr => pr.headRefName === branch).sort((a, b) => (b.state === "OPEN") - (a.state === "OPEN") || b.number - a.number)[0];
};

/** Really merges, in the stand's remote: its base branch moves on, as it would on GitHub. */
function merge() {
  const rest = args.slice(2), plain = ["--merge", "-m", "--squash", "-s", "--delete-branch", "-d", "--admin", "--auto"], valued = ["--match-head-commit", "--subject", "-t", "--body", "-b"];
  const given = [];
  for (let index = 0; index < rest.length; index += 1) {
    const [name] = rest[index].split("=");
    if (valued.includes(name)) { if (!rest[index].includes("=")) index += 1; }
    else if (!rest[index].startsWith("-")) given.push(rest[index]);
    else if (!plain.includes(rest[index])) fail(`the stand's gh does not know: gh ${args.join(" ")}`);
  }
  const pr = find(given[0]), any = (...names) => names.some(name => rest.includes(name));
  if (!pr) fail("no such pull request");
  if (pr.state !== "OPEN") fail(`pull request #${pr.number} is ${pr.state.toLowerCase()}, not open`);
  const identity = { GIT_AUTHOR_NAME: "试场", GIT_AUTHOR_EMAIL: "stand@example.invalid", GIT_COMMITTER_NAME: "试场", GIT_COMMITTER_EMAIL: "stand@example.invalid" };
  // The remote of the directory it is asked in, as `shown` and `find` read it: some tests put this `gh` beside a repository of their own.
  const origin = git("remote", "get-url", "origin");
  const remote = (...command) => execFileSync("git", ["--git-dir", origin, ...command], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...identity } }).toString().trim();
  const base = remote("rev-parse", "--verify", `refs/heads/${pr.baseRefName}`), head = remote("rev-parse", "--verify", `refs/heads/${pr.headRefName}`);
  const expected = value("--match-head-commit");
  if (expected && expected !== head) fail("Head branch was modified. Review and try the merge again.");
  const commits = remote("rev-list", `${base}..${head}`).split("\n").filter(Boolean).map(oid => ({ oid }));
  if (!commits.length) fail(`No commits between ${pr.baseRefName} and ${pr.headRefName}`);
  const size = changes(remote(...numstat, `${base}...${head}`));
  let tree;
  try { tree = remote("merge-tree", "--write-tree", base, head).split("\n")[0]; }
  catch { fail(`Pull request #${pr.number} is not mergeable: the merge commit cannot be cleanly created.`); }
  const squash = any("--squash", "-s"), subject = value("--subject") ?? value("-t") ?? (squash ? `${pr.title} (#${pr.number})` : `Merge pull request #${pr.number} from ${pr.headRefName}`);
  const commit = remote("commit-tree", tree, "-p", base, ...(squash ? [] : ["-p", head]), "-m", subject, "-m", value("--body") ?? value("-b") ?? pr.title);
  remote("update-ref", `refs/heads/${pr.baseRefName}`, commit, base);
  if (any("--delete-branch", "-d")) remote("update-ref", "-d", `refs/heads/${pr.headRefName}`, head);
  save(all().map(row => row.number === pr.number ? { ...row, state: "MERGED", mergedAt: new Date().toISOString(), merged: { headRefOid: head, commits, mergeCommit: { oid: commit }, ...size } } : row));
  console.log(`✓ Merged pull request #${pr.number} (${pr.title})`);
}

const [group, action] = args, operand = args[2] && !args[2].startsWith("-") ? args[2] : undefined;
if (group === "auth" && action === "status") process.stdout.write("Logged in to the stand\n");
else if (group === "pr" && action === "list") {
  const state = (value("--state") ?? "open").toUpperCase(), head = value("--head"), base = value("--base");
  const list = all().filter(pr => (state === "ALL" || pr.state === state) && (!head || pr.headRefName === head) && (!base || pr.baseRefName === base));
  console.log(JSON.stringify(list.slice(0, Number(value("--limit") ?? 30)).map(shown)));
} else if (group === "pr" && action === "view") {
  const pr = find(operand);
  if (!pr) fail(`no pull requests found for branch "${operand ?? current()}"`);
  console.log(JSON.stringify(shown(pr)));
} else if (group === "api" && /^repos\/[\w./-]+\/actions\/jobs\/\d+\/logs$/.test(args.at(-1))) {
  if (existsSync(at("switch", "gh")) && readFileSync(at("switch", "gh"), "utf8").trim() === "no-logs") fail("gh: Not Found (HTTP 404)");
  const line = text => `2026-01-01T00:00:00.0000000Z ${text}\n`;
  process.stdout.write([...Array.from({ length: 140 }, (_, index) => line(`\u001b[32m✔\u001b[0m 第 ${index + 1} 条测试过了`)), line("\u001b[31m✖\u001b[0m 金额是负数的时候，减号放在前面"), line("  AssertionError: ¥-5 !== -¥5"),
    line("##[error]Process completed with exit code 1."), line("Post job cleanup."), line("Cleaning up orphan processes")].join(""));
} else if (group === "pr" && action === "create") {
  const head = value("--head") ?? value("-H") ?? current(), base = value("--base") ?? value("-B") ?? "main", list = all();
  if (!git("ls-remote", "origin", `refs/heads/${head}`)) fail(`must first push the current branch ${head} to a remote`);
  const open = list.find(pr => pr.state === "OPEN" && pr.headRefName === head);
  if (open) fail(`a pull request for branch "${head}" into branch "${open.baseRefName}" already exists:\n${open.url}`);
  const number = list.length + 1, url = `https://example.invalid/stand/pull/${number}`;
  save([...list, { number, url, title: value("--title") ?? value("-t") ?? git("log", "-1", "--format=%s"), body: value("--body") ?? value("-b") ?? "", state: "OPEN", headRefName: head, baseRefName: base, headRefOid: null }]);
  console.log(url);
} else if (group === "pr" && action === "merge") merge();
// Not one of the real program's: what its checks are to be, for the commit it stands at now.
else if (group === "stand" && action === "checks") {
  const pr = find(operand), how = args[3];
  if (!pr) fail("no such pull request");
  let job = 0;
  const check = (name, status, conclusion = "") => ({ __typename: "CheckRun", workflowName: "CI", name, status, conclusion, startedAt: "2026-01-01T00:00:00Z", detailsUrl: `${pr.url.replace(/\/pull\/\d+$/, "")}/actions/runs/${pr.number}/job/${job += 1}` });
  const passed = ["unit", "build", "docs", "browser (1)", "browser (2)", "integration"].map(name => check(name, "COMPLETED", "SUCCESS")), skipped = check("release", "COMPLETED", "SKIPPED");
  const known = { none: [[]], passed: [[...passed, skipped]], running: [[passed[0], check("build", "IN_PROGRESS"), passed[2], check("browser (1)", "QUEUED"), check("browser (2)", "QUEUED"), passed[5]]],
    failed: [[check("unit", "COMPLETED", "FAILURE"), ...passed.slice(1, 4), check("browser (2)", "COMPLETED", "CANCELLED"), check("integration", "IN_PROGRESS"), skipped]],
    conflict: [passed, "CONFLICTING"], unknown: [passed, "UNKNOWN"] }[how];
  if (!known) fail("none | running | failed | passed | conflict | unknown");
  const [said, mergeable = "MERGEABLE"] = known;
  save(all().map(row => row.number === pr.number ? { ...row, checks: { head: shown({ ...pr, checks: null }).headRefOid, said, mergeable } } : row));
}
else if (group === "pr" && action === "close") {
  const pr = find(operand);
  if (!pr) fail("no such pull request");
  save(all().map(row => row.number === pr.number ? { ...row, state: "CLOSED" } : row));
} else fail(`the stand's gh does not know: gh ${args.join(" ")}`);
