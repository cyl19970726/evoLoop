import { lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { DomainError } from "@evoloop/contracts/ports";
import type { SceneTree, SceneTreeEntry } from "@evoloop/contracts/scene";
import { TURN_DIFF_LIMITS, type TurnDiffChange, type TurnDiffFile } from "@evoloop/contracts/turn-diffs";
import { fields, git } from "./git.js";
import type { Shadow } from "./shadow.js";

export const TREE_LIMIT = 2_000;
/** Lines of all patches asked for together, so that one generated file does not have to be printed to be dropped. */
const PATCH_LINES = 40_000;

/** What differs between two trees as the page shows it. Every file is counted; patches stop at the same limits as a Turn's own diff. */
export async function diffFiles(shadow: Shadow, from: string, to: string, only?: ReadonlySet<string>): Promise<{ files: TurnDiffFile[]; total: number; added: number; removed: number; truncated: boolean }> {
  if (from === to) return { files: [], total: 0, added: 0, removed: 0, truncated: false };
  const raw = fields((await shadow.run(["diff-tree", "-r", "-z", "-M", "--raw", "--numstat", "--no-ext-diff", "--no-textconv", from, to])).text);
  type Row = { path: string; old: string | null; change: TurnDiffChange; added: number; removed: number; blocks: number };
  const status = new Map<string, string>(); let all: Row[] = [], i = 0;
  while (raw[i]?.startsWith(":")) { const kind = raw[i]!.split(" ").at(-1)!, renamed = /^[RC]/.test(kind); status.set(raw[i + (renamed ? 2 : 1)]!, kind[0]!); i += renamed ? 3 : 2; }
  while (i < raw.length) {
    const [added, removed, path] = raw[i]!.split("\t") as [string, string, string], old = path ? null : raw[i + 1]!, name = path || raw[i + 2]!, kind = status.get(name) ?? "M";
    all.push({ path: name, old, change: kind === "A" ? "add" : kind === "D" ? "delete" : old !== null ? "rename" : "update", added: Number(added) || 0, removed: Number(removed) || 0, blocks: kind === "T" ? 2 : 1 });
    i += path ? 1 : 3;
  }
  if (only) all = all.filter(row => only.has(row.path) || row.old !== null && only.has(row.old));
  const shown = all.slice(0, TURN_DIFF_LIMITS.files), wanted: Row[] = []; let lines = 0;
  for (const row of shown) { lines += row.added + row.removed; if (lines <= PATCH_LINES) wanted.push(row); else lines -= row.added + row.removed; }
  const patches = new Map<string, string>();
  if (wanted.length) {
    const text = await shadow.run(["diff-tree", "-r", "-p", "-M", "--no-ext-diff", "--no-textconv", "--no-color", from, to, "--", ...wanted.flatMap(row => row.old === null ? [row.path] : [row.old, row.path])],
      { env: { GIT_LITERAL_PATHSPECS: "1" } }).then(answer => answer.text, () => null);
    // Inside a patch no line starts like this: content lines begin with a space, + or -.
    const blocks = text?.split(/^(?=diff --git )/m) ?? [];
    if (blocks.length === wanted.reduce((n, row) => n + row.blocks, 0)) { let at = 0; for (const row of wanted) { patches.set(row.path, blocks.slice(at, at + row.blocks).join("").replace(/\n$/, "")); at += row.blocks; } }
  }
  let bytes = 0;
  const files = shown.map(({ path, change, added, removed }): TurnDiffFile => {
    const patch = patches.get(path), size = patch === undefined ? 0 : Buffer.byteLength(patch), keep = patch !== undefined && size <= TURN_DIFF_LIMITS.patchBytes && bytes + size <= TURN_DIFF_LIMITS.turnBytes;
    if (keep) bytes += size;
    return { path, change, added, removed, patch: keep ? patch : null, patchTruncated: !keep };
  });
  return { files, total: all.length, added: all.reduce((n, r) => n + r.added, 0), removed: all.reduce((n, r) => n + r.removed, 0), truncated: all.length > shown.length || files.some(file => file.patchTruncated) };
}

/** A path inside the working directory that is reached without following a link. */
async function inside(root: string, path: string): Promise<string> {
  const parts = path.split("/").filter(Boolean);
  if (path.startsWith("/") || path.includes("\0") || parts.some(part => part === ".." || part === "." || part === ".git")) throw new DomainError("FORBIDDEN", "只能看这个会话工作目录里面的");
  let at = root;
  for (const part of parts) {
    at = join(at, part);
    const info = await lstat(at).catch(() => null);
    if (!info) throw new DomainError("NOT_FOUND", "没有这个目录");
    if (info.isSymbolicLink()) throw new DomainError("FORBIDDEN", "这是一个指向别处的链接，不往里看");
    if (!info.isDirectory()) throw new DomainError("NOT_FOUND", "这不是目录");
  }
  return at;
}
/** One level of the working directory. `changed`: what is not committed, by path. */
export async function listTree(cwd: string, path: string, changed: ReadonlyMap<string, SceneTreeEntry["change"]> | null): Promise<SceneTree> {
  const root = await realpath(cwd).catch(() => { throw new DomainError("NOT_FOUND", "工作目录已经不在了"); }), prefix = path.split("/").filter(Boolean).map(part => `${part}/`).join("");
  const gone = new Map<string, SceneTreeEntry>();
  for (const [name, change] of changed ?? []) if (change === "deleted" && name.startsWith(prefix)) {
    const rest = name.slice(prefix.length), cut = rest.indexOf("/");
    gone.set(cut < 0 ? rest : rest.slice(0, cut), { name: cut < 0 ? rest : rest.slice(0, cut), kind: cut < 0 ? "file" : "directory", change: "deleted" });
  }
  // A directory that is gone can still be walked: its files were there in the last commit.
  const found = await inside(root, path).then(dir => readdir(dir, { withFileTypes: true })).catch(error => { if (gone.size && (error as { code?: string }).code === "NOT_FOUND") return []; if (["EACCES", "EPERM"].includes((error as { code?: string }).code ?? "")) throw new DomainError("FORBIDDEN", "没有权限读这个目录"); throw error; });
  const names = found.filter(item => item.name !== ".git"), ignored = new Set<string>();
  if (changed && names.length) {
    const answer = await git(["check-ignore", "-z", "--stdin"], { cwd: root, answers: [0, 1, 128], input: `${names.map(item => prefix + item.name + (item.isDirectory() ? "/" : "")).join("\0")}\0` });
    for (const name of fields(answer.text)) ignored.add(name.replace(/\/$/, ""));
  }
  const items = names.filter(item => !ignored.has(prefix + item.name)).map((item): SceneTreeEntry => ({ name: item.name, kind: item.isDirectory() ? "directory" : "file", change: item.isDirectory() ? null : changed?.get(prefix + item.name) ?? null }));
  const there = new Set(items.map(item => item.name));
  for (const item of gone.values()) if (!there.has(item.name)) items.push(item);
  items.sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name));
  return { items: items.slice(0, TREE_LIMIT), truncated: items.length > TREE_LIMIT };
}
