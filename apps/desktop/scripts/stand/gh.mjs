#!/usr/bin/env node
/**
 * Answers as `gh` does for the few things asked of it here, about pull requests kept in <stand>/gh/prs.json. The branch heads are read from the
 * stand's own remote with git, so a pull request says what was really pushed. Every call is written to <stand>/gh/calls.log, and anything not
 * understood fails loudly. `stand.ts set <directory> gh=down` makes every call fail as with no network.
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

/** The fields `--json` asked for, with what git knows now. */
const shown = pr => {
  const head = git("ls-remote", "origin", `refs/heads/${pr.headRefName}`).split("\t")[0] || pr.headRefOid;
  const commits = head ? git("rev-list", `origin/${pr.baseRefName}..${head}`).split("\n").filter(Boolean).map(oid => ({ oid })) : [];
  const whole = { ...pr, headRefOid: head, commits, statusCheckRollup: [], isDraft: false };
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
} else if (group === "pr" && action === "create") {
  const head = value("--head") ?? value("-H") ?? current(), base = value("--base") ?? value("-B") ?? "main", list = all();
  if (!git("ls-remote", "origin", `refs/heads/${head}`)) fail(`must first push the current branch ${head} to a remote`);
  const open = list.find(pr => pr.state === "OPEN" && pr.headRefName === head);
  if (open) fail(`a pull request for branch "${head}" into branch "${open.baseRefName}" already exists:\n${open.url}`);
  const number = list.length + 1, url = `https://example.invalid/stand/pull/${number}`;
  save([...list, { number, url, title: value("--title") ?? value("-t") ?? git("log", "-1", "--format=%s"), body: value("--body") ?? value("-b") ?? "", state: "OPEN", headRefName: head, baseRefName: base, headRefOid: null }]);
  console.log(url);
} else if (group === "pr" && (action === "merge" || action === "close")) {
  const pr = find(operand);
  if (!pr) fail("no such pull request");
  save(all().map(row => row.number === pr.number ? { ...row, state: action === "merge" ? "MERGED" : "CLOSED", ...(action === "merge" ? { mergedAt: new Date().toISOString() } : {}) } : row));
} else fail(`the stand's gh does not know: gh ${args.join(" ")}`);
