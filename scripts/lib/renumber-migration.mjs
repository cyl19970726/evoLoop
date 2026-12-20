import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Directories under packages/adapter-postgres that hold numbered migration files. `rollback` carries the number too. */
export const MIGRATION_DIRS = ["migrations", "schema", "rollback"];
export const MIGRATION_PACKAGE = "packages/adapter-postgres";
const FILE = /^(\d{3})_(.+)\.(mjs|sql)$/;
const pad = number => String(number).padStart(3, "0");

const git = (root, args, exec = execFileSync) => exec("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] });

/** Migration files in the working tree that the base branch does not have: this branch's own, committed or not. */
export function ownMigrationFiles(root, base = "origin/main", exec = execFileSync) {
  const onBase = git(root, ["ls-tree", "-r", "--name-only", base, "--", ...MIGRATION_DIRS.map(dir => `${MIGRATION_PACKAGE}/${dir}`)], exec)
    .split("\n").filter(Boolean);
  const known = new Set(onBase);
  const own = [];
  for (const dir of MIGRATION_DIRS) {
    const folder = join(root, MIGRATION_PACKAGE, dir);
    if (!existsSync(folder)) continue;
    for (const name of readdirSync(folder).sort()) {
      const match = FILE.exec(name);
      const path = `${MIGRATION_PACKAGE}/${dir}/${name}`;
      if (match && !known.has(path)) own.push({ dir, name, number: match[1], stem: match[2], path });
    }
  }
  return { own, onBase };
}

/** The largest number the base branch holds. Migrations run in number order and a database already at that number cannot take a smaller one. */
export const baseMaximum = onBase => Math.max(0, ...onBase.map(path => Number(FILE.exec(path.split("/").pop())?.[1] ?? 0)));

/**
 * What to rename. Every new migration of this branch (or only those with a number in `from`) moves to consecutive numbers starting at `to`
 * (default: past the base branch and past every number another open PR holds). A number at or below the base maximum is refused: a database
 * already migrated to the base cannot run an earlier number afterwards.
 */
export function planRenumber({ own, onBase, otherPrNumbers = [], from = [], to = null }) {
  const chosen = own.filter(file => !from.length || from.includes(file.number));
  if (!chosen.length) throw new Error(from.length ? `这个分支没有编号为 ${from.join("、")} 的新迁移文件` : "这个分支没有基线上没有的迁移文件，不用改号");
  const base = baseMaximum(onBase);
  const floor = Math.max(base, ...otherPrNumbers.map(Number));
  const migrations = [...new Map(chosen.map(file => [`${file.number}_${file.stem}`, file])).values()]
    .sort((a, b) => a.number.localeCompare(b.number) || a.stem.localeCompare(b.stem));
  const start = to === null ? floor + 1 : Number(to);
  if (!Number.isInteger(start) || start <= base)
    throw new Error(`新号必须大于基线上的最大号 ${pad(base)}：已经迁移到基线的数据库不能再插入更小的号`);
  const taken = new Set(otherPrNumbers.map(Number));
  const renames = [];
  migrations.forEach((file, index) => {
    const number = start + index;
    if (taken.has(number)) throw new Error(`新号 ${pad(number)} 已被另一个开放 PR 占用；不写 --to 会自动选 ${pad(floor + 1)}`);
    renames.push([`${file.number}_${file.stem}`, `${pad(number)}_${file.stem}`]);
  });
  const byOld = new Map(renames);
  const moves = chosen.map(file => ({ from: file.path,
    to: `${MIGRATION_PACKAGE}/${file.dir}/${byOld.get(`${file.number}_${file.stem}`)}.${file.name.split(".").pop()}` }));
  return { renames, moves };
}

/** Applies a plan: moves the files (git mv when tracked) and rewrites every `OLD_stem` reference in the files this branch touches. */
export function applyRenumber(root, plan, { touched = [], exec = execFileSync } = {}) {
  for (const move of plan.moves) {
    try { git(root, ["mv", move.from, move.to], exec); }
    catch { renameSync(join(root, move.from), join(root, move.to)); }
  }
  const changed = [];
  for (const file of new Set([...plan.moves.map(move => move.to), ...touched])) {
    const path = join(root, file);
    if (!existsSync(path) || !/\.(mjs|sql|ts|md|json|js|yml)$/.test(file)) continue;
    const text = readFileSync(path, "utf8");
    let next = text;
    for (const [oldKey, newKey] of plan.renames) next = next.split(oldKey).join(newKey);
    if (next !== text) { writeFileSync(path, next); changed.push(file); }
  }
  return changed;
}

/** Lines that name an old number in prose ("迁移 186", "migration 186") cannot be rewritten safely: the script lists them for the author. */
export function proseMentions(root, plan, files) {
  const hits = [];
  for (const file of new Set(files)) {
    const path = join(root, file);
    if (!existsSync(path) || !/\.(md|ts|mjs|sql)$/.test(file)) continue;
    readFileSync(path, "utf8").split("\n").forEach((line, index) => {
      for (const [oldKey] of plan.renames)
        if (new RegExp(`(?:迁移|migration)\\s*${oldKey.slice(0, 3)}\\b`, "i").test(line)) hits.push(`${file}:${index + 1}`);
    });
  }
  return hits;
}

/** Files this branch has changed against the base, including uncommitted and new ones. */
export function touchedFiles(root, base = "origin/main", exec = execFileSync) {
  const names = new Set();
  for (const args of [["diff", "--name-only", `${base}...HEAD`], ["diff", "--name-only", "HEAD"], ["ls-files", "--others", "--exclude-standard"]])
    for (const name of git(root, args, exec).split("\n").filter(Boolean)) names.add(name);
  return [...names];
}

/** The numbers other open PRs hold that the base branch does not have yet. `prs` are as `readOpenPrState` returns them. */
export function numbersHeldByOtherPrs(prs, mainFiles, mine = null) {
  const onMain = new Set(mainFiles);
  const numbers = new Set();
  for (const pr of prs) {
    if (pr.number === mine) continue;
    for (const file of pr.files) {
      const match = /^packages\/adapter-postgres\/(?:migrations|schema)\/(\d{3})_/.exec(file.path);
      if (match && !onMain.has(file.path)) numbers.add(match[1]);
    }
  }
  return [...numbers];
}
